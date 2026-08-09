import test from 'node:test';
import assert from 'node:assert/strict';
import { URL_MASTER_HEADERS, EXPANSION_HEADERS } from '../src/config.js';
import { evaluateAndClaim } from '../src/expansion-gate.js';

function clientWith(configRows, sourceRows = null) {
  const reads = [];
  const writes = [];
  return {
    reads,
    writes,
    spreadsheets: {
      values: {
        async get({ range }) {
          reads.push(range);
          if (range.startsWith('CONFIG!')) return { data: { values: configRows } };
          if (range.startsWith('URL_MASTER!') && sourceRows) return { data: { values: sourceRows } };
          throw new Error(`Unexpected read: ${range}`);
        },
        async batchUpdate(request) { writes.push(request); return { data: {} }; },
      },
    },
  };
}

test('an early dry-run wake reads only CONFIG and performs no write', async () => {
  process.env.SPREADSHEET_ID = 'test-sheet';
  const client = clientWith([
    ['EXPANSION_AUTOMATION_STATE', 'RUNNING'],
    ['LAST_ATTEMPT_AT', '2026-08-08T20:00:00.000Z'],
    ['NEXT_DUE_AT', '2026-08-08T20:30:00.000Z'],
    ['EXPANSION_PENDING_COUNT', '54'],
    ['EXPANSION_TESTING_COUNT', '3'],
    ['EXPANSION_VALIDATED_COUNT', '15'],
    ['EXPANSION_BLOCKED_COUNT', '30'],
  ]);
  const result = await evaluateAndClaim(client, { now: new Date('2026-08-08T20:10:00.000Z'), dryRun: true });
  assert.equal(result.shouldScan, false);
  assert.deepEqual(client.reads, ['CONFIG!A1:B100']);
  assert.equal(client.writes.length, 0);
  assert.deepEqual(result.counts, { pending: 54, testing: 3, validated: 15, blocked: 30 });
});

test('a forced dry run reads the selected pool and performs no write', async () => {
  process.env.SPREADSHEET_ID = 'test-sheet';
  const headers = [...URL_MASTER_HEADERS, ...EXPANSION_HEADERS];
  const source = ['Yes', 'Institution A', 'https://example.org', 'AUTO', '2', '', '', '', 'AUTO', '', '', '0', '', '', '', 'TESTING', '0', '0', '', '', ''];
  const client = clientWith([
    ['EXPANSION_AUTOMATION_STATE', 'RUNNING'],
    ['LAST_ATTEMPT_AT', '2026-08-08T20:00:00.000Z'],
    ['NEXT_DUE_AT', '2026-08-08T20:30:00.000Z'],
    ['EXPANSION_BATCH_SIZE', '6'],
  ], [headers, source]);
  const result = await evaluateAndClaim(client, { now: new Date('2026-08-08T20:10:00.000Z'), dryRun: true, forceDue: true });
  assert.equal(result.shouldScan, true);
  assert.equal(result.batchId.length, 16);
  assert.deepEqual(client.reads, ['CONFIG!A1:B100', 'URL_MASTER!A1:U500']);
  assert.equal(client.writes.length, 0);
});
