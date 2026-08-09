import test from 'node:test';
import assert from 'node:assert/strict';
import { finalizeExecution } from '../src/expansion-finalize.js';

function clientWith(configRows) {
  const writes = [];
  return {
    writes,
    spreadsheets: {
      values: {
        async get() { return { data: { values: configRows } }; },
        async batchUpdate(request) { writes.push(request); return { data: {} }; },
      },
    },
  };
}

test('failed execution releases its lease without shifting NEXT_DUE_AT', async () => {
  process.env.SPREADSHEET_ID = 'test-sheet';
  const client = clientWith([
    ['ACTIVE_RUN_TOKEN', 'token-a'],
    ['RUN_STARTED_AT', '2026-08-08T20:00:00.000Z'],
    ['NEXT_DUE_AT', '2026-08-08T20:30:00.000Z'],
    ['EXPANSION_AUTOMATION_STATE', 'RUNNING'],
  ]);
  const result = await finalizeExecution(client, { runToken: 'token-a', succeeded: false, now: new Date('2026-08-08T20:05:00.000Z') });
  assert.equal(result.updates.ACTIVE_RUN_TOKEN, '');
  assert.equal(Object.hasOwn(result.updates, 'NEXT_DUE_AT'), false);
  const updatedRanges = client.writes[0].requestBody.data.map((entry) => entry.range);
  assert.equal(updatedRanges.includes('CONFIG!B3'), false);
});

test('dry-run finalization performs no reads or writes', async () => {
  const client = { spreadsheets: { values: { get() { throw new Error('unexpected read'); } } } };
  const result = await finalizeExecution(client, { runToken: 'token-a', succeeded: true, dryRun: true });
  assert.equal(result.skipped, true);
});
