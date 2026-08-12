import test from 'node:test';
import assert from 'node:assert/strict';
import { FIRST_REPAIR_INSTITUTIONS, SECOND_REPAIR_INSTITUTIONS, parseInstitutionList, scanRunContext, selectRunSources } from '../src/config.js';
import { EXPANSION_STATES, FAILURE_CLASSES, expansionBatchId, expansionCounts, resultSignature, selectCapacityRefill, selectNextBatch, transitionExpansionSource } from '../src/expansion-state.js';
import { hasEmploymentEvidence, isGenericNavigationTitle, verifyCandidate } from '../src/rules.js';
import { explicitlyZeroVacancies } from '../src/zero-state.js';
import { verifyJobPage } from '../src/verify.js';

function page(url, html) { return { requestedUrl: url, finalUrl: url, html, text: String(html).replace(/<[^>]+>/g, ' '), error: null, method: 'CHEERIO' }; }

const FALSE_POSITIVE_TITLES = ['Visit','Who we are','What we do','The building','Support us','Organization','Opening hours','Partners','Programme','Team','Shop','Newsletter','Zie ook','Bezoeken','Steun ons','Wie we zijn','Wat we doen','Het gebouw','The Family of Migrants','Now showing','HKU as a workplace','Applying step by step','Vacatures','Vacancies','Jobs','Careers'];
test('rejects known v3.4 navigation and content false positives', () => { for (const title of FALSE_POSITIVE_TITLES) assert.equal(isGenericNavigationTitle(title), true, title); });
test('recognises plain Dutch and English employment evidence', () => { assert.equal(hasEmploymentEvidence('36 uur'), true); assert.equal(hasEmploymentEvidence('15 tot 36 uur per week'), true); assert.equal(hasEmploymentEvidence('24 hours per week'), true); assert.equal(hasEmploymentEvidence('0.8 FTE'), true); assert.equal(hasEmploymentEvidence('Solliciteer voor 24 augustus'), true); assert.equal(hasEmploymentEvidence('salaris volgens CAO'), true); assert.equal(hasEmploymentEvidence('Bezoldiging volgens de geldende richtlijn'), true); });
test('requires both vacancy identity and employment evidence', () => { assert.deepEqual(verifyCandidate({ title: 'Manager Partnerships', identityProof: true, employmentText: '32–36 uur, solliciteer voor 24 augustus' }), { verified: true, reason: 'identity and employment evidence present' }); assert.equal(verifyCandidate({ title: 'Manager Partnerships', identityProof: false, employmentText: '32–36 uur' }).verified, false); assert.equal(verifyCandidate({ title: 'Manager Partnerships', identityProof: true, employmentText: '' }).verified, false); });
test('rejects internship, trainee, volunteer-only, unpaid and open applications', () => { for (const text of ['Internship 32 hours','Stage 4 dagen','Vrijwilligersfunctie','vrijwilligersvacature','administrateur als vrijwilliger','Unpaid role','Open sollicitatie']) assert.equal(verifyCandidate({ title: 'Candidate', identityProof: true, employmentText: text }).verified, false, text); for (const title of ['Vrijwilliger','Vrijwilliger Gastenteam','Volunteer Guide']) assert.equal(verifyCandidate({ title, identityProof: true, employmentText: '8 uur per week' }).verified, false, title); });
test('allows paid volunteer-coordination roles when employment evidence exists', () => { assert.equal(verifyCandidate({ title: 'Vrijwilligerscoördinator', identityProof: true, employmentText: '24 uur per week, salaris volgens cao, solliciteer voor 12 augustus' }).verified, true); });
test('allows unusual paid cultural-sector titles when the evidence gates pass', () => { for (const title of ['Archivaris','Digital Process Owner','Lid Raad van Toezicht','Interieurbouwer/Timmerman','AV-coördinator','Depotbeheerder']) assert.equal(verifyCandidate({ title, identityProof: true, employmentText: '24 uur per week, solliciteer voor 20 augustus' }).verified, true, title); });
test('recognises explicit no-opening statements on confirmed vacancy pages', () => {
  assert.equal(explicitlyZeroVacancies({ text: 'Currently, we have no job openings.' }), true);
  assert.equal(explicitlyZeroVacancies({ text: 'Currently we have no open positions.' }), true);
  assert.equal(explicitlyZeroVacancies({ text: 'Currently, we have two job openings.' }), false);
});

test('repair selection preserves pipe characters, selects exactly eight sources, and requires dry-run mode', () => {
  const encoded = FIRST_REPAIR_INSTITUTIONS.join(';');
  assert.deepEqual(parseInstitutionList(encoded), FIRST_REPAIR_INSTITUTIONS);
  const sources = FIRST_REPAIR_INSTITUTIONS.map((institution) => ({ institution, enabled: false, expansionState: 'BLOCKED' }));
  const context = scanRunContext({ REPAIR_SOURCES: encoded, DRY_RUN: 'true', AUTO_EXPANSION: 'true' });
  assert.deepEqual(selectRunSources(sources, context).map((source) => source.institution), FIRST_REPAIR_INSTITUTIONS);
  assert.throws(() => selectRunSources(sources, scanRunContext({ REPAIR_SOURCES: encoded })), /requires DRY_RUN=true/);
});

test('second repair selection preserves pipe characters and selects exactly five sources', () => {
  const encoded = SECOND_REPAIR_INSTITUTIONS.join(';');
  assert.deepEqual(parseInstitutionList(encoded), SECOND_REPAIR_INSTITUTIONS);
  const sources = SECOND_REPAIR_INSTITUTIONS.map((institution) => ({ institution, enabled: false, expansionState: 'BLOCKED' }));
  const context = scanRunContext({ REPAIR_SOURCES: encoded, DRY_RUN: 'true' });
  assert.deepEqual(selectRunSources(sources, context).map((source) => source.institution), SECOND_REPAIR_INSTITUTIONS);
  assert.equal(context.label, 'Repair batch');
});

test('page-not-found titles are rejected as stale vacancy links', () => {
  const sourceUrl = 'https://example.org/vacatures/';
  const url = 'https://example.org/vacatures/old-role';
  const result = verifyJobPage({ title: 'Old role', url, sourceUrl, method: 'DETAIL_LINK', identityProof: true }, page(url, '<html><head><title>Pagina niet gevonden</title></head><body><main><h1>Pagina niet gevonden</h1></main></body></html>'));
  assert.equal(result.decision, 'REJECTED');
  assert.equal(result.reason, 'job page not found');
});

test('past closing dates are rejected only when a scan timestamp is supplied', () => {
  const sourceUrl = 'https://example.org/vacatures/';
  const url = 'https://example.org/vacatures/producer';
  const candidate = { title: 'Producer', url, sourceUrl, method: 'DETAIL_LINK', identityProof: true };
  const jobPage = page(url, '<html><head><title>Producer</title></head><body><main><h1>Producer</h1><p>32 uur per week. Salaris volgens cao. Solliciteer uiterlijk 8 augustus 2026.</p></main></body></html>');
  assert.equal(verifyJobPage(candidate, jobPage).decision, 'VERIFIED');
  const expired = verifyJobPage(candidate, jobPage, '2026-08-10T12:00:00.000Z');
  assert.equal(expired.decision, 'REJECTED');
  assert.equal(expired.reason, 'closing date has passed');
  const structured = verifyJobPage({ ...candidate, structured: { validThrough: '2026-08-08' } }, page(url, '<html><head><title>Producer</title></head><body><main><h1>Producer</h1><p>32 uur per week. Salaris volgens cao. Solliciteer nu.</p></main></body></html>'), '2026-08-10T12:00:00.000Z');
  assert.equal(structured.reason, 'closing date has passed');
});

const POC_SOURCES = [
  { enabled: true, institution: 'Kunstinstituut Melly' },
  { enabled: true, institution: 'Kunsthal Rotterdam' },
  { enabled: true, institution: 'Nieuwe Instituut | Huis Sonneveld' },
];
const EXPANSION_SOURCES = [
  ...POC_SOURCES,
  { enabled: true, institution: 'Roodkapje' },
  { enabled: true, institution: 'LUX Nijmegen' },
  { enabled: true, institution: 'HKU' },
];

test('POC safety gate still rejects additional enabled sources by default', () => {
  const context = scanRunContext({ POC_ONLY: 'true' });
  assert.throws(() => selectRunSources(EXPANSION_SOURCES, context), /POC safety gate failed/);
});

test('accepted expansion can run the POC subset without weakening the default safety gate', () => {
  const context = scanRunContext({ POC_ONLY: 'true', ALLOW_ADDITIONAL_ENABLED: 'true' });
  assert.deepEqual(selectRunSources(EXPANSION_SOURCES, context).map((source) => source.institution), POC_SOURCES.map((source) => source.institution));
  assert.equal(context.label, 'POC');
  assert.equal(context.statePrefix, 'POC');
});

test('expansion mode scans every enabled source and writes expansion state labels', () => {
  const context = scanRunContext({});
  assert.equal(selectRunSources(EXPANSION_SOURCES, context).length, 6);
  assert.equal(context.label, 'Expansion');
  assert.equal(context.statePrefix, 'EXPANSION');
});

test('automated expansion selects only the six TESTING sources', () => {
  const sources = Array.from({ length: 12 }, (_, index) => ({ institution: `Source ${index + 1}`, enabled: true, expansionState: index < 6 ? 'VALIDATED' : 'TESTING' }));
  const context = scanRunContext({ AUTO_EXPANSION: 'true', EXPANSION_BATCH_SIZE: '6' });
  assert.deepEqual(selectRunSources(sources, context).map((source) => source.institution), ['Source 7','Source 8','Source 9','Source 10','Source 11','Source 12']);
  assert.equal(context.maxAttempts, 4);
});

test('automated expansion refuses more active sources than the batch limit', () => {
  const sources = Array.from({ length: 7 }, (_, index) => ({ institution: `Source ${index + 1}`, expansionState: 'TESTING' }));
  const context = scanRunContext({ AUTO_EXPANSION: 'true', EXPANSION_BATCH_SIZE: '6' });
  assert.throws(() => selectRunSources(sources, context), /exceed batch size 6/);
});

test('a source validates only after two matching clean results', () => {
  const signature = resultSignature(['source', 'VERIFIED|Role|https://example.org/job']);
  const first = transitionExpansionSource({ attempts: 0, cleanStreak: 0, resultSignature: '' }, { clean: true, signature, reason: 'clean' });
  assert.equal(first.expansionState, EXPANSION_STATES.TESTING);
  assert.equal(first.cleanStreak, 1);
  const second = transitionExpansionSource(first, { clean: true, signature, reason: 'clean' });
  assert.equal(second.expansionState, EXPANSION_STATES.VALIDATED);
  assert.equal(second.cleanStreak, 2);
});

test('a changed clean result resets the clean streak', () => {
  const next = transitionExpansionSource({ attempts: 1, cleanStreak: 1, resultSignature: 'old' }, { clean: true, signature: 'new', reason: 'changed' });
  assert.equal(next.expansionState, EXPANSION_STATES.TESTING);
  assert.equal(next.cleanStreak, 1);
});

test('repeated unresolved results become a blocker without stopping later batches', () => {
  const next = transitionExpansionSource({ attempts: 3, cleanStreak: 0, resultSignature: 'same' }, { clean: false, signature: 'same', reason: 'login wall' }, { maxAttempts: 4 });
  assert.equal(next.expansionState, EXPANSION_STATES.BLOCKED);
  assert.equal(next.enabled, false);
  const sources = [{ expansionState: 'BLOCKED' }, ...Array.from({ length: 8 }, () => ({ expansionState: 'PENDING' }))];
  assert.equal(selectNextBatch(sources, 6).length, 6);
  assert.deepEqual(expansionCounts(sources), { pending: 8, testing: 0, validated: 0, blocked: 1 });
});

test('rolling capacity fills only the available testing slots', () => {
  const sources = [
    ...Array.from({ length: 4 }, (_, index) => ({ institution: `Active ${index + 1}`, expansionState: 'TESTING' })),
    ...Array.from({ length: 4 }, (_, index) => ({ institution: `Pending ${index + 1}`, expansionState: 'PENDING' })),
  ];
  const capacity = selectCapacityRefill(sources, 6);
  assert.equal(capacity.active.length, 4);
  assert.deepEqual(capacity.refill.map((source) => source.institution), ['Pending 1', 'Pending 2']);
  assert.equal(capacity.selected.length, 6);
});

test('batch identity is stable for the same selected source order', () => {
  const sources = [
    { rowNumber: 2, institution: 'A', expansionState: 'TESTING' },
    { rowNumber: 3, institution: 'B', expansionState: 'PENDING' },
  ];
  assert.equal(expansionBatchId(sources, 2), expansionBatchId(structuredClone(sources), 2));
  const changedSelection = structuredClone(sources);
  changedSelection[1].institution = 'C';
  assert.notEqual(expansionBatchId(sources, 2), expansionBatchId(changedSelection, 2));
});

test('rolling capacity rejects an oversized active pool', () => {
  const sources = Array.from({ length: 7 }, () => ({ expansionState: 'TESTING' }));
  assert.throws(() => selectCapacityRefill(sources, 6), /exceed batch size 6/);
});

test('a repeated deterministic ambiguity blocks after two observations', () => {
  const first = transitionExpansionSource({ enabled: true, attempts: 0, cleanStreak: 0, resultSignature: '' }, {
    clean: false,
    failureClass: FAILURE_CLASSES.DETERMINISTIC_AMBIGUITY,
    signature: 'same-ambiguity',
    reason: 'No explicit zero statement',
  });
  assert.equal(first.expansionState, EXPANSION_STATES.TESTING);
  const second = transitionExpansionSource(first, {
    clean: false,
    failureClass: FAILURE_CLASSES.DETERMINISTIC_AMBIGUITY,
    signature: 'same-ambiguity',
    reason: 'No explicit zero statement',
  });
  assert.equal(second.expansionState, EXPANSION_STATES.BLOCKED);
  assert.equal(second.attempts, 2);
});

test('transient failures retain the four-attempt safety allowance', () => {
  let source = { enabled: true, attempts: 0, cleanStreak: 0, resultSignature: '' };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    source = transitionExpansionSource(source, { clean: false, failureClass: FAILURE_CLASSES.TRANSIENT_TECHNICAL, signature: 'timeout', reason: 'timeout' });
    assert.equal(source.expansionState, EXPANSION_STATES.TESTING);
  }
  source = transitionExpansionSource(source, { clean: false, failureClass: FAILURE_CLASSES.TRANSIENT_TECHNICAL, signature: 'timeout', reason: 'timeout' });
  assert.equal(source.expansionState, EXPANSION_STATES.BLOCKED);
});

test('controller failures do not charge a source attempt', () => {
  const source = { enabled: true, expansionState: 'TESTING', attempts: 2, cleanStreak: 1, resultSignature: 'clean', blockerReason: '' };
  const next = transitionExpansionSource(source, { clean: false, failureClass: FAILURE_CLASSES.CONTROLLER_FAILURE, signature: 'missing', reason: 'missing result' });
  assert.deepEqual(next, source);
});
