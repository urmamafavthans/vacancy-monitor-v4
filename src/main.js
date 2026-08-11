import { scanRunContext, selectRunSources } from './config.js';
import { diagnosticRow } from './diagnostics.js';
import { resolveVacancySource } from './discovery.js';
import { EXPANSION_STATES, FAILURE_CLASSES, expansionCounts, resultSignature, selectCapacityRefill, transitionExpansionSource } from './expansion-state.js';
import { extractCandidates } from './extract.js';
import { loadPages } from './loader.js';
import { normalizeVerifiedVacancy } from './normalize.js';
import { appendDiagnostics, createSheetsClient, ensureExpansionColumns, readConfig, readUrlMaster, setConfigValue, setConfigValues, updateExpansionSources, updateResolvedSource, updateSourceStatus, upsertVerifiedVacancies } from './sheets.js';
import { verifyJobPage } from './verify.js';
import { explicitlyZeroVacancies } from './zero-state.js';
import { applySourceProfile, sourceProfile } from './source-profiles.js';

function sameUrl(a, b) { try { const x = new URL(a); const y = new URL(b); x.hash = ''; y.hash = ''; return x.toString().replace(/\/$/, '') === y.toString().replace(/\/$/, ''); } catch { return a === b; } }
function errorText(error) { return error?.stack || error?.message || String(error); }

function applyControlPatch(source, patch) {
  Object.assign(source, patch);
  if (patch.enabled !== undefined) source.enabled = patch.enabled;
}

function progressConfig(sources, context, state) {
  const counts = expansionCounts(sources);
  return {
    MIGRATION_STATE: state,
    EXPANSION_AUTOMATION_STATE: state.includes('COMPLETE') ? 'COMPLETE' : 'RUNNING',
    EXPANSION_BATCH_SIZE: String(context.batchSize),
    EXPANSION_MAX_ATTEMPTS: String(context.maxAttempts),
    EXPANSION_INTERVAL_MINUTES: '30',
    EXPANSION_PENDING_COUNT: String(counts.pending),
    EXPANSION_TESTING_COUNT: String(counts.testing),
    EXPANSION_VALIDATED_COUNT: String(counts.validated),
    EXPANSION_BLOCKED_COUNT: String(counts.blocked),
    EXPANSION_FINAL_REPORTED: 'No',
  };
}

async function prepareAutomatedExpansion(client, context) {
  if (!context.dryRun) await ensureExpansionColumns(client);
  const config = await readConfig(client);
  let sources = await readUrlMaster(client);
  if (config.get('EXPANSION_AUTOMATION_STATE') === 'COMPLETE') return { complete: true, sources, active: [] };

  const isFreshController = sources.every((source) => !source.expansionState);
  if (isFreshController) {
    if (config.get('MIGRATION_STATE') !== 'EXPANSION_BATCH_1_ACCEPTED') throw new Error('Expansion bootstrap refused: Batch 1 acceptance is not recorded in CONFIG.');
    const accepted = sources.filter((source) => source.enabled);
    if (!accepted.length || accepted.length > context.batchSize) throw new Error(`Expansion bootstrap refused: expected 1-${context.batchSize} accepted enabled sources, found ${accepted.length}.`);
    const acceptedRows = new Set(accepted.map((source) => source.rowNumber));
    const patches = sources.map((source) => ({
      source,
      patch: acceptedRows.has(source.rowNumber)
        ? { expansionState: EXPANSION_STATES.VALIDATED, cleanStreak: 2, attempts: 0, resultSignature: '', lastValidationRun: source.lastChecked, blockerReason: '' }
        : { expansionState: EXPANSION_STATES.PENDING, cleanStreak: 0, attempts: 0, resultSignature: '', lastValidationRun: '', blockerReason: '' },
    }));
    if (!context.dryRun) await updateExpansionSources(client, patches);
    for (const { source, patch } of patches) applyControlPatch(source, patch);
  }

  let capacity = selectCapacityRefill(sources, context.batchSize);
  if (!capacity.selected.length) {
    const counts = expansionCounts(sources);
    const state = counts.blocked ? 'EXPANSION_VALIDATION_COMPLETE_WITH_BLOCKERS' : 'EXPANSION_VALIDATION_COMPLETE';
    if (!context.dryRun) await setConfigValues(client, progressConfig(sources, context, state));
    return { complete: true, sources, active: [] };
  }
  if (capacity.refill.length) {
    const patches = capacity.refill.map((source) => ({ source, patch: { enabled: true, expansionState: EXPANSION_STATES.TESTING, cleanStreak: 0, attempts: 0, resultSignature: '', lastValidationRun: '', blockerReason: '' } }));
    if (!context.dryRun) await updateExpansionSources(client, patches);
    for (const { source, patch } of patches) applyControlPatch(source, patch);
    capacity = selectCapacityRefill(sources, context.batchSize);
  }
  const active = capacity.selected;

  if (!context.dryRun) await setConfigValues(client, {
    ...progressConfig(sources, context, 'EXPANSION_AUTOMATED_RUNNING'),
    EXPANSION_ACTIVE_BATCH: active.map((source) => source.institution).join(' | '),
  });
  return { complete: false, sources, active };
}

async function finishAutomatedRun(client, sources, active, results, context, runId) {
  const patches = active.map((source) => {
    const result = results.get(source.rowNumber) || { clean: false, failureClass: FAILURE_CLASSES.CONTROLLER_FAILURE, signature: resultSignature(['missing-result']), reason: 'No terminal result was recorded for this source' };
    const lastValidationRun = result.failureClass === FAILURE_CLASSES.CONTROLLER_FAILURE ? source.lastValidationRun : runId;
    return { source, patch: { ...transitionExpansionSource(source, result, { requiredCleanRuns: 2, maxAttempts: context.maxAttempts }), lastValidationRun } };
  });
  if (!context.dryRun) await updateExpansionSources(client, patches);
  for (const { source, patch } of patches) applyControlPatch(source, patch);

  const capacity = selectCapacityRefill(sources, context.batchSize);
  if (capacity.refill.length) {
    const nextPatches = capacity.refill.map((source) => ({ source, patch: { enabled: true, expansionState: EXPANSION_STATES.TESTING, cleanStreak: 0, attempts: 0, resultSignature: '', lastValidationRun: '', blockerReason: '' } }));
    if (!context.dryRun) await updateExpansionSources(client, nextPatches);
    for (const { source, patch } of nextPatches) applyControlPatch(source, patch);
  }

  const counts = expansionCounts(sources);
  const complete = counts.pending === 0 && counts.testing === 0;
  const state = complete ? (counts.blocked ? 'EXPANSION_VALIDATION_COMPLETE_WITH_BLOCKERS' : 'EXPANSION_VALIDATION_COMPLETE') : 'EXPANSION_AUTOMATED_RUNNING';
  if (!context.dryRun) await setConfigValues(client, {
    ...progressConfig(sources, context, state),
    EXPANSION_ACTIVE_BATCH: sources.filter((source) => source.expansionState === EXPANSION_STATES.TESTING).map((source) => source.institution).join(' | '),
  });
  return { complete, counts };
}

async function main() {
  const client = await createSheetsClient();
  const context = scanRunContext();
  let sources;
  let enabled;
  if (context.autoExpansion) {
    const prepared = await prepareAutomatedExpansion(client, context);
    if (prepared.complete) { console.log('Automated expansion is complete; scheduled run exits without scanning.'); return; }
    sources = prepared.sources;
    enabled = prepared.active;
  } else {
    sources = await readUrlMaster(client);
    enabled = selectRunSources(sources, context);
  }

  const runTime = new Date().toISOString();
  const runId = process.env.GITHUB_RUN_ID || `local-${Date.now()}`;
  const diagnostics = [];
  const verifiedRows = [];
  const results = new Map();
  let technicalErrors = 0;
  console.log(`Vacancy Monitor v4 ${context.label}: ${enabled.length} source(s)${context.dryRun ? ' [DRY RUN]' : ''}.`);

  for (const source of enabled) {
    const scanSource = applySourceProfile(source);
    console.log(`\n[${source.institution}] ENTRY ${source.entryUrl}`);
    if (!context.dryRun) await updateSourceStatus(client, source, { lastChecked: runTime, status: source.status || 'Not checked', activeVacancies: source.activeVacancies, notes: 'Automated expansion scan started' });
    try {
      const resolution = await resolveVacancySource(scanSource, loadPages);
      if (!resolution.resolvedUrl) {
        const error = resolution.method === 'ENTRY_ERROR';
        if (error) technicalErrors += 1;
        const decision = error ? 'ERROR' : 'AMBIGUOUS';
        const reason = 'No confirmed vacancy source resolved';
        diagnostics.push(diagnosticRow({ runTime, runId, institution: source.institution, entryUrl: source.entryUrl, route: 'ENTRY', extractionMethod: resolution.method, decision, reason, evidence: resolution.trace.join(' | ') }));
        const failureClass = error ? FAILURE_CLASSES.TRANSIENT_TECHNICAL : FAILURE_CLASSES.DETERMINISTIC_AMBIGUITY;
        results.set(source.rowNumber, { clean: false, failureClass, signature: resultSignature(['', decision, failureClass, resolution.method, ...resolution.trace]), reason: `${reason}: ${resolution.trace.join(' | ')}`.slice(0, 500) });
        if (!context.dryRun) await updateSourceStatus(client, source, { lastChecked: runTime, status: error ? 'Error' : 'Needs adapter', activeVacancies: 0, notes: `${resolution.method}: ${resolution.trace.join(' | ')}`.slice(0, 1000) });
        continue;
      }

      const resolvedUrl = resolution.resolvedUrl;
      const sourcePage = resolution.page;
      if (!context.dryRun) await updateResolvedSource(client, source, resolvedUrl);
      diagnostics.push(diagnosticRow({ runTime, runId, institution: source.institution, entryUrl: source.entryUrl, resolvedSourceUrl: resolvedUrl, route: 'ENTRY', extractionMethod: resolution.method, decision: 'VERIFIED', reason: 'Vacancy source resolved', evidence: resolution.trace.join(' | ') }));
      console.log(`[${source.institution}] SOURCE ${resolvedUrl} via ${resolution.method}`);
      const candidates = extractCandidates(sourcePage, scanSource);
      console.log(`[${source.institution}] candidates=${candidates.length}`);

      if (!candidates.length) {
        const zeroState = explicitlyZeroVacancies(sourcePage);
        const decision = zeroState ? 'VERIFIED' : 'AMBIGUOUS';
        const reason = zeroState ? 'Confirmed vacancy source explicitly reports zero vacancies' : 'Confirmed vacancy source contained no extractable job candidates';
        diagnostics.push(diagnosticRow({ runTime, runId, institution: source.institution, entryUrl: source.entryUrl, resolvedSourceUrl: resolvedUrl, route: 'SOURCE', extractionMethod: sourcePage.method, decision, reason, evidence: zeroState ? 'explicit zero-vacancy statement' : `source loader=${sourcePage.method}` }));
        const failureClass = zeroState ? FAILURE_CLASSES.NONE : FAILURE_CLASSES.DETERMINISTIC_AMBIGUITY;
        results.set(source.rowNumber, { clean: zeroState, failureClass, signature: resultSignature([resolvedUrl, decision, failureClass, 'zero-candidates']), reason });
        if (!context.dryRun) await updateSourceStatus(client, source, { lastChecked: runTime, status: zeroState ? 'No vacancies found' : 'Needs adapter', activeVacancies: 0, notes: `${resolution.method}; source=${resolvedUrl}` });
        continue;
      }

      const detailUrls = [...new Set(candidates.filter((candidate) => !sameUrl(candidate.url, resolvedUrl)).map((candidate) => candidate.url))].slice(0, 25);
      const detailPages = await loadPages(detailUrls, { forceBrowser: sourceProfile(scanSource)?.forceBrowserDetails === true });
      const candidateResults = [];
      let sourceVerified = 0;
      for (const candidate of candidates) {
        const page = sameUrl(candidate.url, resolvedUrl) ? sourcePage : detailPages.get(candidate.url);
        const verification = verifyJobPage(candidate, page, runTime);
        const displayTitle = verification.title || candidate.title;
        candidateResults.push(`${verification.decision}|${displayTitle}|${candidate.url}`);
        diagnostics.push(diagnosticRow({ runTime, runId, institution: source.institution, entryUrl: source.entryUrl, resolvedSourceUrl: resolvedUrl, candidateTitle: displayTitle, candidateUrl: candidate.url, route: 'JOB', extractionMethod: `${candidate.method}/${page?.method || 'NO_PAGE'}`, decision: verification.decision, reason: verification.reason, evidence: verification.evidence }));
        console.log(`[${source.institution}] ${verification.decision}: ${displayTitle}`);
        if (verification.decision === 'ERROR') technicalErrors += 1;
        if (verification.decision === 'VERIFIED') { sourceVerified += 1; verifiedRows.push(normalizeVerifiedVacancy(candidate, source, verification, runTime)); }
      }
      const unresolved = candidateResults.filter((line) => /^(?:AMBIGUOUS|ERROR)\|/.test(line));
      const clean = unresolved.length === 0;
      const reason = clean ? `All ${candidates.length} candidate(s) accounted for` : `${unresolved.length} candidate(s) remain ambiguous or errored`;
      const failureClass = clean ? FAILURE_CLASSES.NONE : unresolved.some((line) => line.startsWith('ERROR|')) ? FAILURE_CLASSES.TRANSIENT_TECHNICAL : FAILURE_CLASSES.DETERMINISTIC_AMBIGUITY;
      results.set(source.rowNumber, { clean, failureClass, signature: resultSignature([resolvedUrl, failureClass, ...candidateResults]), reason });
      if (!context.dryRun) await updateSourceStatus(client, source, { lastChecked: runTime, status: clean ? (sourceVerified ? 'OK' : 'No vacancies found') : 'Needs adapter', activeVacancies: sourceVerified, notes: `${resolution.method}; candidates=${candidates.length}; verified=${sourceVerified}; source=${resolvedUrl}`.slice(0, 1000) });
    } catch (error) {
      technicalErrors += 1;
      const message = errorText(error);
      diagnostics.push(diagnosticRow({ runTime, runId, institution: source.institution, entryUrl: source.entryUrl, route: 'SYSTEM', extractionMethod: 'EXCEPTION', decision: 'ERROR', reason: 'Unhandled source error', evidence: message }));
      const stableMessage = error?.message || String(error);
      results.set(source.rowNumber, { clean: false, failureClass: FAILURE_CLASSES.TRANSIENT_TECHNICAL, signature: resultSignature([source.entryUrl, 'ERROR', FAILURE_CLASSES.TRANSIENT_TECHNICAL, 'EXCEPTION', stableMessage]), reason: message.slice(0, 500) });
      if (!context.dryRun) await updateSourceStatus(client, source, { lastChecked: runTime, status: 'Error', activeVacancies: 0, notes: message.slice(0, 1000) });
    }
  }

  const upsert = context.dryRun ? { inserted: 0, updated: 0 } : await upsertVerifiedVacancies(client, verifiedRows);
  if (!context.dryRun) await appendDiagnostics(client, diagnostics);
  if (context.autoExpansion) {
    const progress = await finishAutomatedRun(client, sources, enabled, results, context, runId);
    console.log(`Expansion progress: validated=${progress.counts.validated}, blocked=${progress.counts.blocked}, pending=${progress.counts.pending}, testing=${progress.counts.testing}`);
  } else {
    if (!context.dryRun) await setConfigValue(client, 'MIGRATION_STATE', technicalErrors ? `${context.statePrefix}_SCAN_COMPLETE_WITH_ERRORS` : `${context.statePrefix}_SCAN_COMPLETE_REVIEW_REQUIRED`);
  }
  console.log(`\nVerified vacancies: ${verifiedRows.length}`);
  console.log(`VACANCY_LOG inserted=${upsert.inserted}, updated=${upsert.updated}`);
  console.log(`Diagnostics rows: ${diagnostics.length}`);
  console.log(`Technical errors: ${technicalErrors}`);
  if (technicalErrors) throw new Error(`${context.label} completed with ${technicalErrors} technical error(s). Review SCAN_DIAGNOSTICS.`);
}

main().catch((error) => { console.error(errorText(error)); process.exitCode = 1; });
