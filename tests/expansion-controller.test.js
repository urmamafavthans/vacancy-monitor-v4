import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTROLLER_DECISIONS, CONTROLLER_HEALTH, claimUpdates, evaluateController, runToken } from '../src/expansion-controller.js';

const BASE = { EXPANSION_AUTOMATION_STATE: 'RUNNING', CONTROLLER_VERSION: 'expansion-v2' };

test('initial controller state is due and receives a deterministic token', () => {
  const now = new Date('2026-08-08T20:00:00.000Z');
  const result = evaluateController(BASE, { now });
  assert.equal(result.decision, CONTROLLER_DECISIONS.DUE);
  assert.equal(result.nextDueAt, now.toISOString());
  assert.equal(result.runToken, runToken('expansion-v2', now.toISOString()));
});

test('missing next due time is reconstructed from the last attempt', () => {
  const result = evaluateController({ ...BASE, LAST_ATTEMPT_AT: '2026-08-08T20:00:00.000Z' }, { now: new Date('2026-08-08T20:10:00.000Z') });
  assert.equal(result.decision, CONTROLLER_DECISIONS.EARLY);
  assert.equal(result.nextDueAt, '2026-08-08T20:30:00.000Z');
  assert.equal(result.correctedNextDueAt, true);
});

test('exact due time claims one window and schedules the next from claim time', () => {
  const result = evaluateController({ ...BASE, NEXT_DUE_AT: '2026-08-08T20:30:00.000Z' }, { now: new Date('2026-08-08T20:30:00.000Z') });
  const updates = claimUpdates(result);
  assert.equal(result.decision, CONTROLLER_DECISIONS.DUE);
  assert.equal(updates.LAST_ATTEMPT_AT, '2026-08-08T20:30:00.000Z');
  assert.equal(updates.NEXT_DUE_AT, '2026-08-08T21:00:00.000Z');
});

test('active valid lease blocks a duplicate execution', () => {
  const result = evaluateController({
    ...BASE,
    NEXT_DUE_AT: '2026-08-08T20:00:00.000Z',
    ACTIVE_RUN_TOKEN: 'active',
    RUN_STARTED_AT: '2026-08-08T20:00:00.000Z',
  }, { now: new Date('2026-08-08T20:10:00.000Z') });
  assert.equal(result.decision, CONTROLLER_DECISIONS.BLOCKED);
});

test('expired lease is recovered exactly as a due execution', () => {
  const result = evaluateController({
    ...BASE,
    NEXT_DUE_AT: '2026-08-08T20:00:00.000Z',
    ACTIVE_RUN_TOKEN: 'stale',
    RUN_STARTED_AT: '2026-08-08T18:00:00.000Z',
  }, { now: new Date('2026-08-08T20:00:00.000Z') });
  assert.equal(result.decision, CONTROLLER_DECISIONS.DUE);
  assert.equal(result.health, CONTROLLER_HEALTH.RECOVERING);
});

test('elapsed time identifies delayed and stalled controllers', () => {
  const delayed = evaluateController({ ...BASE, LAST_ATTEMPT_AT: '2026-08-08T20:00:00.000Z', NEXT_DUE_AT: '2026-08-08T20:30:00.000Z' }, { now: new Date('2026-08-08T20:46:00.000Z') });
  assert.equal(delayed.health, CONTROLLER_HEALTH.DELAYED);
  const stalled = evaluateController({ ...BASE, LAST_ATTEMPT_AT: '2026-08-08T19:00:00.000Z', NEXT_DUE_AT: '2026-08-08T19:30:00.000Z' }, { now: new Date('2026-08-08T20:01:00.000Z') });
  assert.equal(stalled.health, CONTROLLER_HEALTH.STALLED);
});

test('complete controller cannot restart', () => {
  const result = evaluateController({ ...BASE, EXPANSION_AUTOMATION_STATE: 'COMPLETE' }, { now: new Date('2026-08-08T20:00:00.000Z'), forceDue: true });
  assert.equal(result.decision, CONTROLLER_DECISIONS.COMPLETE);
});

test('one hundred ten-minute wakes never claim the same due window twice', () => {
  const config = { ...BASE };
  const tokens = new Set();
  const start = new Date('2026-08-08T00:00:00.000Z').getTime();
  for (let index = 0; index < 100; index += 1) {
    const result = evaluateController(config, { now: new Date(start + index * 10 * 60_000) });
    if (result.decision !== CONTROLLER_DECISIONS.DUE) continue;
    assert.equal(tokens.has(result.runToken), false);
    tokens.add(result.runToken);
    Object.assign(config, claimUpdates(result), { ACTIVE_RUN_TOKEN: '', RUN_STARTED_AT: '', LAST_COMPLETED_RUN_TOKEN: result.runToken });
  }
  assert.equal(tokens.size, 34);
});
