import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CONTROLLER_DECISIONS, claimUpdates, evaluateController, wakeUpdates } from './expansion-controller.js';
import { expansionBatchId, expansionCounts } from './expansion-state.js';
import { createSheetsClient, readConfig, readUrlMaster, setConfigValues } from './sheets.js';

function enabled(value) { return String(value || '').toLowerCase() === 'true'; }

export async function evaluateAndClaim(client, {
  now = new Date(),
  dryRun = false,
  forceDue = false,
  intervalMinutes = 30,
} = {}) {
  if (forceDue && !dryRun) throw new Error('force_due is permitted only when dry_run is true.');
  const config = await readConfig(client);
  let decision = evaluateController(config, { now, intervalMinutes, forceDue });
  let counts = {
    pending: Number(config.get('EXPANSION_PENDING_COUNT') || 0),
    testing: Number(config.get('EXPANSION_TESTING_COUNT') || 0),
    validated: Number(config.get('EXPANSION_VALIDATED_COUNT') || 0),
    blocked: Number(config.get('EXPANSION_BLOCKED_COUNT') || 0),
  };
  if (decision.decision === CONTROLLER_DECISIONS.DUE) {
    const sources = await readUrlMaster(client);
    const batchSize = Math.max(1, Number(config.get('EXPANSION_BATCH_SIZE') || 6));
    decision = evaluateController(config, { now, intervalMinutes, forceDue, batchId: expansionBatchId(sources, batchSize) });
    counts = expansionCounts(sources);
  }

  if (!dryRun) {
    const updates = decision.decision === CONTROLLER_DECISIONS.DUE
      ? claimUpdates(decision, intervalMinutes)
      : wakeUpdates(decision);
    await setConfigValues(client, updates);
    if (decision.decision === CONTROLLER_DECISIONS.DUE) {
      const confirmed = await readConfig(client);
      if (confirmed.get('ACTIVE_RUN_TOKEN') !== decision.runToken) throw new Error('Execution lease read-back failed; scanning is blocked.');
    }
  }

  return {
    ...decision,
    dryRun,
    forceDue,
    shouldScan: decision.decision === CONTROLLER_DECISIONS.DUE,
    counts,
  };
}

function appendOutput(path, values) {
  if (!path) return;
  appendFileSync(path, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(''));
}

function summary(result) {
  return [
    '## Expansion controller wake',
    '',
    `- Decision: ${result.decision}`,
    `- Health: ${result.health}`,
    `- Current time: ${result.now}`,
    `- Next due: ${result.nextDueAt || 'complete'}`,
    `- Batch ID: ${result.batchId || 'not loaded'}`,
    `- Dry run: ${result.dryRun}`,
    `- Testing: ${result.counts.testing}`,
    `- Pending: ${result.counts.pending}`,
    `- Validated: ${result.counts.validated}`,
    `- Blocked: ${result.counts.blocked}`,
    '',
    result.message,
    '',
  ].join('\n');
}

async function main() {
  const client = await createSheetsClient();
  const result = await evaluateAndClaim(client, {
    dryRun: enabled(process.env.DRY_RUN),
    forceDue: enabled(process.env.FORCE_DUE),
    intervalMinutes: Number(process.env.EXPANSION_INTERVAL_MINUTES || 30),
  });
  appendOutput(process.env.GITHUB_OUTPUT, {
    should_scan: result.shouldScan,
    run_token: result.runToken,
    decision: result.decision,
    health: result.health,
    batch_id: result.batchId || '',
  });
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(result));
  console.log(summary(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error?.stack || error?.message || String(error)); process.exitCode = 1; });
}
