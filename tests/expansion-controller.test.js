import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTROLLER_DECISIONS, CONTROLLER_HEALTH, claimUpdates, evaluateController, runToken, wakeUpdates } from '../src/expansion-controller.js';

const BASE = { EXPANSION_AUTOMATION_STATE: 'RUNNING', CONTROLLER_VERSION: 'expansion-v2' };

test('initial controller state is due and receives a deterministic token', () => {
  const now = new Date('2026-08-08T20:00:00.000Z');
  const result = evaluateController(BASE, { now, batchId: 'batch-a' });
  assert.equal(result.decision, CONTROLLER_DECISIONS.DUE);
  assert.equal(result.nextDueAt, now.toISOString());
  assert.equal(result.runToken, runToken('batch-a', now.toISOString()));
});

test('missing next due time is reconstructed from the last attempt', () => {
  const result = evaluateController({ ...BASE, LAST_ATTEMPT_AT: '2026-08-08T20:00:00.000Z' }, { now: new Date('2026-08-08T20:10:00.000Z') });
  assert.equal(result.decision, CONTROLLER_DECISIONS.EARLY);
  assert.equal(result.nextDueAt, '2026-08-08T20:30:00.000Z');
  assert.equal(result.correctedNextDueAt, true);
});

test('corrupted and inconsistent next due times self-correct from the last attempt', () => {
  const corrupted = evaluateController({ ...BASE, LAST_ATTEMPT_AT: '2026-08-08T20:00:00.000Z', NEXT_DUE_AT: 'broken' }, { now: new Date('2026-08-08T20:10:00.000Z') });
  assert.equal(corrupted.nextDueAt, '2026-08-08T20:30:00.000Z');
  assert.equal(corrupted.correctedNextDueAt, true);
  const inconsistent = evaluateController({ ...BASE, LAST_ATTEMPT_AT: '2026-08-08T20:00:00.000Z', NEXT_DUE_AT: '2026-08-08T21:30:00.000Z' }, { now: new Date('2026-08-08T20:10:00.000Z') });
  assert.equal(inconsistent.nextDueAt, '2026-08-08T20:30:00.000Z');
  assert.equal(inconsistent.correctedNextDueAt, true);
});

test('invalid last attempt blocks scanning instead of guessing', () => {
  const result = evaluateController({ ...BASE, LAST_ATTEMPT_AT: 'broken' }, { now: new Date('2026-08-08T20:00:00.000Z') });
  assert.equal(result.decision, CONTROLLER_DECISIONS.BLOCKED);
  assert.equal(result.health, CONTROLLER_HEALTH.ERROR);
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

test('an orphan lease without a start time is recovered', () => {
  const result = evaluateController({ ...BASE, NEXT_DUE_AT: '2026-08-08T20:00:00.000Z', ACTIVE_RUN_TOKEN: 'orphan' }, { now: new Date('2026-08-08T20:00:00.000Z') });
  assert.equal(result.decision, CONTROLLER_DECISIONS.DUE);
  assert.equal(result.health, CONTROLLER_HEALTH.RECOVERING);
});

test('three consecutive early wake-ups raise a timing drift warning', () => {
  const result = evaluateController({ ...BASE, NEXT_DUE_AT: '2026-08-08T21:00:00.000Z', CONSECUTIVE_EARLY_WAKES: '2' }, { now: new Date('2026-08-08T20:20:00.000Z') });
  assert.equal(result.decision, CONTROLLER_DECISIONS.EARLY);
  assert.equal(result.health, CONTROLLER_HEALTH.DELAYED);
  assert.equal(result.consecutiveEarlyWakes, 3);
  const updates = wakeUpdates(result);
  assert.equal(updates.LAST_WAKE_DECISION, CONTROLLER_DECISIONS.EARLY);
  assert.equal(updates.TIMING_DRIFT_WARNING_AT, '2026-08-08T20:20:00.000Z');
});

test('a due claim resets timing drift state', () => {
  const result = evaluateController({ ...BASE, NEXT_DUE_AT: '2026-08-08T20:30:00.000Z', CONSECUTIVE_EARLY_WAKES: '3' }, { now: new Date('2026-08-08T20:30:00.000Z'), batchId: 'batch-a' });
  const updates = claimUpdates(result);
  assert.equal(updates.CONSECUTIVE_EARLY_WAKES, '0');
  assert.equal(updates.TIMING_DRIFT_WARNING_AT, '');
});

test('batch identity is part of the one-use due-window token', () => {
  const due = '2026-08-08T20:30:00.000Z';
  assert.notEqual(runToken('batch-a', due), runToken('batch-b', due));
  assert.notEqual(runToken('batch-a', due), runToken('batch-a', '2026-08-08T21:00:00.000Z'));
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
    const result = evaluateController(config, { now: new Date(start + index * 10 * 60_000), batchId: 'stable-batch' });
    if (result.decision !== CONTROLLER_DECISIONS.DUE) continue;
    assert.equal(tokens.has(result.runToken), false);
    tokens.add(result.runToken);
    Object.assign(config, claimUpdates(result), { ACTIVE_RUN_TOKEN: '', RUN_STARTED_AT: '', LAST_COMPLETED_RUN_TOKEN: result.runToken });
  }
  assert.equal(tokens.size, 34);
});
