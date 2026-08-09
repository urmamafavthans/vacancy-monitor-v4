import { createHash } from 'node:crypto';

export const EXPANSION_STATES = Object.freeze({
  PENDING: 'PENDING',
  TESTING: 'TESTING',
  VALIDATED: 'VALIDATED',
  BLOCKED: 'BLOCKED',
});

export const FAILURE_CLASSES = Object.freeze({
  NONE: 'NONE',
  DETERMINISTIC_AMBIGUITY: 'DETERMINISTIC_AMBIGUITY',
  TRANSIENT_TECHNICAL: 'TRANSIENT_TECHNICAL',
  CONTROLLER_FAILURE: 'CONTROLLER_FAILURE',
});

export function normalizedExpansionState(source) {
  const state = String(source?.expansionState || '').trim().toUpperCase();
  return Object.values(EXPANSION_STATES).includes(state) ? state : EXPANSION_STATES.PENDING;
}

export function selectActiveBatch(sources, batchSize) {
  const active = sources.filter((source) => normalizedExpansionState(source) === EXPANSION_STATES.TESTING);
  if (active.length > batchSize) throw new Error(`Expansion safety gate failed: ${active.length} TESTING sources exceed batch size ${batchSize}.`);
  return active;
}

export function selectNextBatch(sources, batchSize) {
  return sources.filter((source) => normalizedExpansionState(source) === EXPANSION_STATES.PENDING).slice(0, batchSize);
}

export function selectCapacityRefill(sources, batchSize) {
  const active = selectActiveBatch(sources, batchSize);
  const available = Math.max(0, batchSize - active.length);
  const refill = selectNextBatch(sources, available);
  return { active, refill, selected: [...active, ...refill] };
}

export function expansionBatchId(sources, batchSize) {
  const { selected } = selectCapacityRefill(sources, batchSize);
  const identity = selected
    .map((source) => `${source.rowNumber}:${String(source.institution || '').trim()}`)
    .join('|') || 'empty';
  return createHash('sha256').update(identity).digest('hex').slice(0, 16);
}

export function resultSignature(parts) {
  const stable = [...parts].map((part) => String(part)).sort().join('\n');
  return createHash('sha256').update(stable).digest('hex').slice(0, 20);
}

export function transitionExpansionSource(source, result, { requiredCleanRuns = 2, maxAttempts = 4 } = {}) {
  if (result.failureClass === FAILURE_CLASSES.CONTROLLER_FAILURE) {
    return {
      enabled: source.enabled,
      expansionState: normalizedExpansionState(source),
      cleanStreak: Number(source.cleanStreak || 0),
      attempts: Number(source.attempts || 0),
      resultSignature: source.resultSignature || '',
      blockerReason: source.blockerReason || '',
    };
  }

  const attempts = Number(source.attempts || 0) + 1;
  if (result.clean) {
    const cleanStreak = source.resultSignature === result.signature ? Number(source.cleanStreak || 0) + 1 : 1;
    const validated = cleanStreak >= requiredCleanRuns;
    return {
      enabled: true,
      expansionState: validated ? EXPANSION_STATES.VALIDATED : EXPANSION_STATES.TESTING,
      cleanStreak,
      attempts,
      resultSignature: result.signature,
      blockerReason: '',
    };
  }

  const repeatedDeterministicFailure = result.failureClass === FAILURE_CLASSES.DETERMINISTIC_AMBIGUITY
    && source.resultSignature === result.signature
    && attempts >= 2;
  const blocked = repeatedDeterministicFailure || attempts >= maxAttempts;
  return {
    enabled: !blocked,
    expansionState: blocked ? EXPANSION_STATES.BLOCKED : EXPANSION_STATES.TESTING,
    cleanStreak: 0,
    attempts,
    resultSignature: result.signature,
    blockerReason: blocked ? result.reason : '',
  };
}

export function expansionCounts(sources) {
  const counts = { pending: 0, testing: 0, validated: 0, blocked: 0 };
  for (const source of sources) counts[normalizedExpansionState(source).toLowerCase()] += 1;
  return counts;
}
