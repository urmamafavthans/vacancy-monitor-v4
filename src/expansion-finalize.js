import { createSheetsClient, readConfig, setConfigValues } from './sheets.js';
import { pathToFileURL } from 'node:url';

function enabled(value) { return String(value || '').toLowerCase() === 'true'; }

export async function finalizeExecution(client, {
  runToken,
  succeeded,
  now = new Date(),
  dryRun = false,
} = {}) {
  if (dryRun || !runToken) return { skipped: true };
  const config = await readConfig(client);
  if (config.get('ACTIVE_RUN_TOKEN') !== runToken) throw new Error('Finalizer refused a run token that does not own the active lease.');
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
  const complete = config.get('EXPANSION_AUTOMATION_STATE') === 'COMPLETE';
  const updates = succeeded ? {
    LAST_SUCCESS_AT: nowIso,
    LAST_COMPLETED_RUN_TOKEN: runToken,
    ACTIVE_RUN_TOKEN: '',
    RUN_STARTED_AT: '',
    CONTROLLER_HEALTH: complete ? 'COMPLETE' : 'HEALTHY',
    CONTROLLER_MESSAGE: complete ? 'Expansion completed successfully.' : 'Due scan completed successfully.',
  } : {
    ACTIVE_RUN_TOKEN: '',
    RUN_STARTED_AT: '',
    NEXT_DUE_AT: new Date(new Date(nowIso).getTime() + 10 * 60_000).toISOString(),
    CONTROLLER_HEALTH: 'ERROR',
    CONTROLLER_MESSAGE: 'The due workflow failed; retry is eligible in 10 minutes.',
    LAST_CONTROLLER_EVENT_AT: nowIso,
  };
  await setConfigValues(client, updates);
  return { skipped: false, succeeded, complete, updates };
}

async function main() {
  const client = await createSheetsClient();
  const result = await finalizeExecution(client, {
    runToken: process.env.RUN_TOKEN || '',
    succeeded: process.env.SCAN_OUTCOME === 'success',
    dryRun: enabled(process.env.DRY_RUN),
  });
  console.log(result.skipped ? 'Finalizer skipped.' : `Finalizer completed: success=${result.succeeded}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error?.stack || error?.message || String(error)); process.exitCode = 1; });
}
