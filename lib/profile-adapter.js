/**
 * Model profile normalization and merge adapter.
 *
 * Pure zero-dependency module: normalizes manual static cost profiles and
 * external quota/rank observations while enforcing freshness, account
 * generation isolation, and shadow-only drift semantics.
 */

export const PROFILE_SOURCES = Object.freeze([
  'manual',
  'dsh-model-rank',
  'dsh-quota-board',
  'merged',
]);

export const QUOTA_STATUSES = Object.freeze([
  'available',
  'tight',
  'unavailable',
  'unknown',
]);

export const DRIFT_STATES = Object.freeze([
  'shadow',
  'normal',
  'warning',
  'unknown',
]);

export const COST_TIERS = Object.freeze([
  'low',
  'mid',
  'high',
  'extreme',
]);

export const MAX_OBSERVED_FUTURE_SKEW_MS = 60_000;

const TRUSTED_QUOTA_STATUSES = Object.freeze(['available', 'tight', 'unavailable']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeNonEmptyString(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizePositiveFinite(value) {
  return isFiniteNumber(value) && value > 0 ? value : undefined;
}

function normalizeFraction(value) {
  return isFiniteNumber(value) && value >= 0 && value <= 1 ? value : undefined;
}

function normalizeCapabilityTags(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  for (const entry of value) {
    const tag = normalizeNonEmptyString(entry);
    if (tag) seen.add(tag);
  }
  return Object.freeze([...seen]);
}

function evaluateFreshness(observedAt, validUntil, nowMs) {
  if (observedAt === undefined) return { fresh: false, reason: 'missing_observed_at' };
  if (validUntil === undefined) return { fresh: false, reason: 'missing_valid_until' };
  if (nowMs === undefined) return { fresh: false, reason: 'missing_now_ms' };
  if (observedAt > nowMs + MAX_OBSERVED_FUTURE_SKEW_MS) {
    return { fresh: false, reason: 'observed_at_in_future' };
  }
  if (validUntil <= Math.max(nowMs, observedAt)) {
    return { fresh: false, reason: 'expired' };
  }
  return { fresh: true, reason: undefined };
}

/**
 * Returns the canonical profile lookup key for a provider/model pair.
 */
export function profileKey(provider, model) {
  return `${provider}:${model}`;
}

/**
 * Normalizes a single raw model profile record without throwing.
 * Returns null for non-objects or records missing non-empty provider/model.
 */
export function normalizeModelProfile(raw, options = {}) {
  if (!isPlainObject(raw)) return null;

  const provider = normalizeNonEmptyString(raw.provider);
  const model = normalizeNonEmptyString(raw.model);
  if (!provider || !model) return null;

  const opts = isPlainObject(options) ? options : {};
  const nowMs = isFiniteNumber(opts.nowMs) ? opts.nowMs : undefined;
  const expectedAccountGeneration = normalizeNonEmptyString(opts.expectedAccountGeneration);

  const source = PROFILE_SOURCES.includes(raw.source) ? raw.source : 'manual';
  const costWeight = normalizePositiveFinite(raw.costWeight);
  const costTier = COST_TIERS.includes(raw.costTier) ? raw.costTier : undefined;
  const capabilityTags = normalizeCapabilityTags(raw.capabilityTags);
  const intelligenceScore = isFiniteNumber(raw.intelligenceScore)
    ? raw.intelligenceScore
    : undefined;
  const driftState = DRIFT_STATES.includes(raw.driftState) ? raw.driftState : 'unknown';

  const accountGeneration = normalizeNonEmptyString(raw.accountGeneration);
  const observedAt = isFiniteNumber(raw.observedAt) ? raw.observedAt : undefined;
  const validUntil = isFiniteNumber(raw.validUntil) ? raw.validUntil : undefined;
  const rawQuotaStatus = QUOTA_STATUSES.includes(raw.quotaStatus) ? raw.quotaStatus : 'unknown';
  const rawRemainingFraction = normalizeFraction(raw.remainingFraction);

  const hasAnyTimestamp = observedAt !== undefined || validUntil !== undefined;

  let fresh = false;
  let quotaStatus = 'unknown';
  let remainingFraction = undefined;
  let quotaTrusted = false;
  let reason = undefined;

  if (source === 'manual' && !hasAnyTimestamp) {
    if (expectedAccountGeneration && accountGeneration !== expectedAccountGeneration) {
      reason = 'account_generation_mismatch';
    }
  } else {
    const freshness = evaluateFreshness(observedAt, validUntil, nowMs);
    fresh = freshness.fresh;
    reason = freshness.reason;

    if (expectedAccountGeneration && accountGeneration !== expectedAccountGeneration) {
      quotaStatus = 'unknown';
      remainingFraction = undefined;
      quotaTrusted = false;
      reason = 'account_generation_mismatch';
    } else if (!fresh) {
      quotaStatus = 'unknown';
      remainingFraction = undefined;
      quotaTrusted = false;
    } else if (!accountGeneration) {
      quotaStatus = 'unknown';
      remainingFraction = undefined;
      quotaTrusted = false;
      reason = 'missing_account_generation';
    } else {
      quotaStatus = rawQuotaStatus;
      remainingFraction = rawRemainingFraction;
      quotaTrusted = TRUSTED_QUOTA_STATUSES.includes(quotaStatus);
      reason = quotaTrusted ? undefined : 'unknown_quota_status';
    }
  }

  return Object.freeze({
    key: profileKey(provider, model),
    provider,
    model,
    source,
    costWeight,
    costTier,
    capabilityTags,
    intelligenceScore,
    quotaStatus,
    remainingFraction,
    fresh,
    quotaTrusted,
    accountGeneration,
    observedAt,
    validUntil,
    driftState,
    driftMode: 'shadow',
    reason,
  });
}

function compareQuotaCandidates(a, b) {
  if (a.quotaTrusted !== b.quotaTrusted) return a.quotaTrusted ? -1 : 1;

  const aExternal = a.source !== 'manual';
  const bExternal = b.source !== 'manual';
  if (a.quotaTrusted && aExternal !== bExternal) return aExternal ? -1 : 1;

  const aMismatch = a.reason === 'account_generation_mismatch';
  const bMismatch = b.reason === 'account_generation_mismatch';
  if (!a.quotaTrusted && aMismatch !== bMismatch) return aMismatch ? -1 : 1;

  const aObserved = a.observedAt ?? -Infinity;
  const bObserved = b.observedAt ?? -Infinity;
  if (aObserved !== bObserved) return bObserved - aObserved;

  const aValidUntil = a.validUntil ?? -Infinity;
  const bValidUntil = b.validUntil ?? -Infinity;
  if (aValidUntil !== bValidUntil) return bValidUntil - aValidUntil;

  return 0;
}

function pickStaticField(primary, candidates, selector, isPresent) {
  const primaryValue = selector(primary);
  if (isPresent(primaryValue)) return primaryValue;

  for (const record of candidates) {
    if (record.source === 'manual') {
      const value = selector(record);
      if (isPresent(value)) return value;
    }
  }
  for (const record of candidates) {
    const value = selector(record);
    if (isPresent(value)) return value;
  }
  return primaryValue;
}

function mergeGroup(records) {
  if (records.length === 1) return records[0];

  const ranked = [...records].sort(compareQuotaCandidates);
  const quotaWinner = ranked[0];
  const latestFirst = [...records].reverse();

  const costWeight = pickStaticField(
    quotaWinner,
    latestFirst,
    (r) => r.costWeight,
    (v) => v !== undefined,
  );
  const costTier = pickStaticField(
    quotaWinner,
    latestFirst,
    (r) => r.costTier,
    (v) => v !== undefined,
  );
  const intelligenceScore = pickStaticField(
    quotaWinner,
    latestFirst,
    (r) => r.intelligenceScore,
    (v) => v !== undefined,
  );
  const capabilityTags = pickStaticField(
    quotaWinner,
    latestFirst,
    (r) => r.capabilityTags,
    (v) => Array.isArray(v) && v.length > 0,
  );
  const driftState = pickStaticField(
    quotaWinner,
    ranked,
    (r) => r.driftState,
    (v) => v !== undefined && v !== 'unknown',
  );

  // Dynamic quota fields and accountGeneration always come atomically from
  // the single winning record of the same provider:model key.
  return Object.freeze({
    key: quotaWinner.key,
    provider: quotaWinner.provider,
    model: quotaWinner.model,
    source: 'merged',
    costWeight,
    costTier,
    capabilityTags,
    intelligenceScore,
    quotaStatus: quotaWinner.quotaStatus,
    remainingFraction: quotaWinner.remainingFraction,
    fresh: quotaWinner.fresh,
    quotaTrusted: quotaWinner.quotaTrusted,
    accountGeneration: quotaWinner.accountGeneration,
    observedAt: quotaWinner.observedAt,
    validUntil: quotaWinner.validUntil,
    driftState: driftState ?? 'unknown',
    driftMode: 'shadow',
    reason: quotaWinner.reason,
  });
}

/**
 * Merges an array of raw model profile records into a Map keyed by
 * `${provider}:${model}`. Malformed entries are skipped without throwing.
 */
export function mergeModelProfiles(records, options = {}) {
  const result = new Map();
  if (!Array.isArray(records)) return result;

  const expectedMap = options.expectedAccountGenerations;
  const resolveExpectedGen = (raw) => {
    const provider = typeof raw?.provider === 'string' ? raw.provider.trim() : '';
    const model = typeof raw?.model === 'string' ? raw.model.trim() : '';
    const key = provider && model ? profileKey(provider, model) : '';
    if (expectedMap instanceof Map) {
      if (key && expectedMap.has(key)) return expectedMap.get(key);
      if (provider && expectedMap.has(provider)) return expectedMap.get(provider);
    } else if (expectedMap && typeof expectedMap === 'object') {
      if (key && Object.prototype.hasOwnProperty.call(expectedMap, key)) return expectedMap[key];
      if (provider && Object.prototype.hasOwnProperty.call(expectedMap, provider)) return expectedMap[provider];
    }
    return options.expectedAccountGeneration;
  };

  const grouped = new Map();
  for (const raw of records) {
    const expectedAccountGeneration = resolveExpectedGen(raw);
    const normalized = normalizeModelProfile(raw, {
      ...options,
      expectedAccountGeneration,
    });
    if (!normalized) continue;
    let bucket = grouped.get(normalized.key);
    if (!bucket) {
      bucket = [];
      grouped.set(normalized.key, bucket);
    }
    bucket.push(normalized);
  }

  for (const [key, group] of grouped.entries()) {
    result.set(key, mergeGroup(group));
  }
  return result;
}

/**
 * Looks up a normalized profile from either a Map or a plain object keyed by
 * `${provider}:${model}`.
 */
export function lookupProfile(profileMap, provider, model) {
  if (!profileMap || typeof provider !== 'string' || typeof model !== 'string') {
    return undefined;
  }
  const key = profileKey(provider, model);
  if (profileMap instanceof Map) {
    return profileMap.get(key);
  }
  if (typeof profileMap === 'object' && Object.prototype.hasOwnProperty.call(profileMap, key)) {
    return profileMap[key];
  }
  return undefined;
}
