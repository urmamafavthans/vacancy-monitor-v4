import { createHash } from 'node:crypto';

export const CONTROLLER_DECISIONS = Object.freeze({
  EARLY: 'EARLY',
  DUE: 'DUE',
  COMPLETE: 'COMPLETE',
  BLOCKED: 'BLOCKED',
});

export const CONTROLLER_HEALTH = Object.freeze({
  HEALTHY: 'HEALTHY',
  DELAYED: 'DELAYED',
  STALLED: 'STALLED',
  RECOVERING: 'RECOVERING',
  COMPLETE: 'COMPLETE',
  ERROR: 'ERROR',
});

function value(config, key) {
  if (config instanceof Map) return config.get(key) || '';
  return String(config?.[key] || '');
}

export function parseTimestamp(input) {
  if (!input) return null;
  const date = new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function runToken(version, dueAt) {
  return createHash('sha256').update(`${version}|${dueAt}`).digest('hex').slice(0, 24);
}

export function evaluateController(config, {
  now = new Date(),
  intervalMinutes = 30,
  delayedMinutes = 15,
  stalledMinutes = 60,
  leaseMinutes = 70,
  forceDue = false,
} = {}) {
  const current = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(current.getTime())) throw new Error('Controller clock is invalid.');
  const nowMs = current.getTime();
  const nowIso = current.toISOString();
  const version = value(config, 'CONTROLLER_VERSION') || 'expansion-v2';

  if (value(config, 'EXPANSION_AUTOMATION_STATE').toUpperCase() === 'COMPLETE') {
    return { decision: CONTROLLER_DECISIONS.COMPLETE, health: CONTROLLER_HEALTH.COMPLETE, now: nowIso, nextDueAt: '', runToken: '', correctedNextDueAt: false, message: 'Expansion is complete.' };
  }

  const lastAttempt = parseTimestamp(value(config, 'LAST_ATTEMPT_AT'));
  const storedNextDue = parseTimestamp(value(config, 'NEXT_DUE_AT'));
  const nextDue = storedNextDue || (lastAttempt ? new Date(lastAttempt.getTime() + intervalMinutes * 60_000) : current);
  const nextDueAt = nextDue.toISOString();
  const correctedNextDueAt = !storedNextDue;
  const activeToken = value(config, 'ACTIVE_RUN_TOKEN');
  const runStarted = parseTimestamp(value(config, 'RUN_STARTED_AT'));
  const leaseAge = runStarted ? nowMs - runStarted.getTime() : Number.POSITIVE_INFINITY;
  const staleLease = Boolean(activeToken) && leaseAge >= leaseMinutes * 60_000;

  if (activeToken && !staleLease) {
    return { decision: CONTROLLER_DECISIONS.BLOCKED, health: CONTROLLER_HEALTH.HEALTHY, now: nowIso, nextDueAt, runToken: activeToken, correctedNextDueAt, message: 'Another execution lease is active.' };
  }

  if (!forceDue && nowMs < nextDue.getTime()) {
    return { decision: CONTROLLER_DECISIONS.EARLY, health: CONTROLLER_HEALTH.HEALTHY, now: nowIso, nextDueAt, runToken: '', correctedNextDueAt, message: 'The next scan is not due yet.' };
  }

  const overdueMs = Math.max(0, nowMs - nextDue.getTime());
  const sinceAttemptMs = lastAttempt ? nowMs - lastAttempt.getTime() : 0;
  let health = CONTROLLER_HEALTH.HEALTHY;
  if (staleLease) health = CONTROLLER_HEALTH.RECOVERING;
  else if (lastAttempt && sinceAttemptMs >= stalledMinutes * 60_000) health = CONTROLLER_HEALTH.STALLED;
  else if (overdueMs > delayedMinutes * 60_000) health = CONTROLLER_HEALTH.DELAYED;

  return {
    decision: CONTROLLER_DECISIONS.DUE,
    health,
    now: nowIso,
    nextDueAt,
    runToken: runToken(version, nextDueAt),
    correctedNextDueAt,
    message: staleLease ? 'Recovered an expired execution lease.' : forceDue ? 'A dry-run scan was forced.' : 'The scan window is due.',
  };
}

export function wakeUpdates(decision) {
  const updates = {
    LAST_WAKE_AT: decision.now,
    CONTROLLER_HEALTH: decision.health,
    CONTROLLER_MESSAGE: decision.message,
    CONTROLLER_VERSION: 'expansion-v2',
  };
  if (decision.correctedNextDueAt) updates.NEXT_DUE_AT = decision.nextDueAt;
  return updates;
}

export function claimUpdates(decision, intervalMinutes = 30) {
  if (decision.decision !== CONTROLLER_DECISIONS.DUE) throw new Error('Only a due decision can claim an execution window.');
  return {
    ...wakeUpdates(decision),
    ACTIVE_RUN_TOKEN: decision.runToken,
    RUN_STARTED_AT: decision.now,
    LAST_ATTEMPT_AT: decision.now,
    NEXT_DUE_AT: new Date(new Date(decision.now).getTime() + intervalMinutes * 60_000).toISOString(),
  };
}
