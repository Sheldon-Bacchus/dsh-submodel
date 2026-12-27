import assert from 'node:assert/strict';
import {
  PROFILE_SOURCES,
  QUOTA_STATUSES,
  DRIFT_STATES,
  COST_TIERS,
  MAX_OBSERVED_FUTURE_SKEW_MS,
  profileKey,
  normalizeModelProfile,
  mergeModelProfiles,
  lookupProfile,
} from '../../lib/profile-adapter.js';
import {
  capacityKey,
  createBatchCapacityLedger,
} from '../../lib/capacity-ledger.js';

const NOW = 1_760_000_000_000;
const HOUR_MS = 3_600_000;

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(error);
  }
}

// ---------------------------------------------------------------------------
// profile-adapter.js tests
// ---------------------------------------------------------------------------

test('exports expected frozen constant sets', () => {
  assert.deepEqual(PROFILE_SOURCES, ['manual', 'dsh-model-rank', 'dsh-quota-board', 'merged']);
  assert.deepEqual(QUOTA_STATUSES, ['available', 'tight', 'unavailable', 'unknown']);
  assert.deepEqual(DRIFT_STATES, ['shadow', 'normal', 'warning', 'unknown']);
  assert.deepEqual(COST_TIERS, ['low', 'mid', 'high', 'extreme']);
  assert.equal(MAX_OBSERVED_FUTURE_SKEW_MS, 60_000);
  assert.equal(Object.isFrozen(PROFILE_SOURCES), true);
  assert.equal(Object.isFrozen(QUOTA_STATUSES), true);
  assert.equal(Object.isFrozen(DRIFT_STATES), true);
  assert.equal(Object.isFrozen(COST_TIERS), true);
});

test('profileKey joins provider and model with colon', () => {
  assert.equal(profileKey('provider-a', 'model-fast'), 'provider-a:model-fast');
});

test('normalizeModelProfile rejects non-objects and missing provider/model', () => {
  assert.equal(normalizeModelProfile(null), null);
  assert.equal(normalizeModelProfile(undefined), null);
  assert.equal(normalizeModelProfile('provider-a:model-x'), null);
  assert.equal(normalizeModelProfile([]), null);
  assert.equal(normalizeModelProfile({ provider: '', model: 'model-x' }), null);
  assert.equal(normalizeModelProfile({ provider: 'provider-a', model: '   ' }), null);
  assert.equal(normalizeModelProfile({ provider: 123, model: 'model-x' }), null);
});

test('fresh external record with validUntil hours in future is trusted', () => {
  const profile = normalizeModelProfile(
    {
      provider: 'provider-a',
      model: 'model-fast',
      source: 'dsh-quota-board',
      quotaStatus: 'available',
      remainingFraction: 0.72,
      accountGeneration: 'gen-1',
      observedAt: NOW - 30_000,
      validUntil: NOW + 6 * HOUR_MS,
      costWeight: 1.5,
      costTier: 'low',
      capabilityTags: ['code', 'fast', 'code'],
      intelligenceScore: 81.5,
      driftState: 'warning',
    },
    { nowMs: NOW, expectedAccountGeneration: 'gen-1' },
  );

  assert.equal(profile.key, 'provider-a:model-fast');
  assert.equal(profile.source, 'dsh-quota-board');
  assert.equal(profile.fresh, true);
  assert.equal(profile.quotaTrusted, true);
  assert.equal(profile.quotaStatus, 'available');
  assert.equal(profile.remainingFraction, 0.72);
  assert.equal(profile.accountGeneration, 'gen-1');
  assert.equal(profile.costWeight, 1.5);
  assert.equal(profile.costTier, 'low');
  assert.deepEqual(profile.capabilityTags, ['code', 'fast']);
  assert.equal(profile.intelligenceScore, 81.5);
  assert.equal(profile.driftState, 'warning');
  assert.equal(profile.driftMode, 'shadow');
  assert.equal(profile.reason, undefined);
});

test('observedAt within 60s future skew is allowed when validUntil > observedAt', () => {
  const profile = normalizeModelProfile(
    {
      provider: 'provider-a',
      model: 'model-fast',
      source: 'dsh-quota-board',
      quotaStatus: 'tight',
      remainingFraction: 0.15,
      accountGeneration: 'gen-1',
      observedAt: NOW + MAX_OBSERVED_FUTURE_SKEW_MS,
      validUntil: NOW + MAX_OBSERVED_FUTURE_SKEW_MS + 1,
    },
    { nowMs: NOW },
  );

  assert.equal(profile.fresh, true);
  assert.equal(profile.quotaTrusted, true);
  assert.equal(profile.quotaStatus, 'tight');
});

test('missing observedAt degrades external dynamic fields without throwing', () => {
  const profile = normalizeModelProfile(
    {
      provider: 'provider-a',
      model: 'model-fast',
      source: 'dsh-quota-board',
      quotaStatus: 'available',
      remainingFraction: 0.9,
      accountGeneration: 'gen-1',
      validUntil: NOW + HOUR_MS,
    },
    { nowMs: NOW },
  );

  assert.equal(profile.fresh, false);
  assert.equal(profile.quotaTrusted, false);
  assert.equal(profile.quotaStatus, 'unknown');
  assert.equal(profile.remainingFraction, undefined);
  assert.equal(profile.reason, 'missing_observed_at');
  assert.equal(profile.driftMode, 'shadow');
});

test('missing validUntil degrades external dynamic fields without throwing', () => {
  const profile = normalizeModelProfile(
    {
      provider: 'provider-a',
      model: 'model-fast',
      source: 'dsh-quota-board',
      quotaStatus: 'available',
      remainingFraction: 0.9,
      accountGeneration: 'gen-1',
      observedAt: NOW - 1000,
    },
    { nowMs: NOW },
  );

  assert.equal(profile.fresh, false);
  assert.equal(profile.quotaTrusted, false);
  assert.equal(profile.quotaStatus, 'unknown');
  assert.equal(profile.remainingFraction, undefined);
  assert.equal(profile.reason, 'missing_valid_until');
});

test('missing nowMs degrades external dynamic fields without throwing', () => {
  const profile = normalizeModelProfile({
    provider: 'provider-a',
    model: 'model-fast',
    source: 'dsh-quota-board',
    quotaStatus: 'available',
    remainingFraction: 0.8,
    accountGeneration: 'gen-1',
    observedAt: NOW - 1000,
    validUntil: NOW + HOUR_MS,
  });

  assert.equal(profile.fresh, false);
  assert.equal(profile.quotaTrusted, false);
  assert.equal(profile.quotaStatus, 'unknown');
  assert.equal(profile.remainingFraction, undefined);
  assert.equal(profile.reason, 'missing_now_ms');
});

test('expired validUntil <= nowMs degrades dynamic fields', () => {
  for (const validUntil of [NOW, NOW - 1]) {
    const profile = normalizeModelProfile(
      {
        provider: 'provider-a',
        model: 'model-fast',
        source: 'dsh-quota-board',
        quotaStatus: 'available',
        remainingFraction: 0.5,
        accountGeneration: 'gen-1',
        observedAt: NOW - 60_000,
        validUntil,
      },
      { nowMs: NOW },
    );

    assert.equal(profile.fresh, false);
    assert.equal(profile.quotaTrusted, false);
    assert.equal(profile.quotaStatus, 'unknown');
    assert.equal(profile.remainingFraction, undefined);
    assert.equal(profile.reason, 'expired');
  }
});

test('observedAt > nowMs + 60_000 degrades dynamic fields', () => {
  const profile = normalizeModelProfile(
    {
      provider: 'provider-a',
      model: 'model-fast',
      source: 'dsh-quota-board',
      quotaStatus: 'available',
      remainingFraction: 0.9,
      accountGeneration: 'gen-1',
      observedAt: NOW + MAX_OBSERVED_FUTURE_SKEW_MS + 1,
      validUntil: NOW + HOUR_MS,
    },
    { nowMs: NOW },
  );

  assert.equal(profile.fresh, false);
  assert.equal(profile.quotaTrusted, false);
  assert.equal(profile.quotaStatus, 'unknown');
  assert.equal(profile.remainingFraction, undefined);
  assert.equal(profile.reason, 'observed_at_in_future');
});

test('validUntil <= observedAt within skew window is rejected as expired', () => {
  const profile = normalizeModelProfile(
    {
      provider: 'provider-a',
      model: 'model-fast',
      source: 'dsh-quota-board',
      quotaStatus: 'available',
      remainingFraction: 0.5,
      accountGeneration: 'gen-1',
      observedAt: NOW + 30_000,
      validUntil: NOW + 20_000,
    },
    { nowMs: NOW },
  );

  assert.equal(profile.fresh, false);
  assert.equal(profile.quotaTrusted, false);
  assert.equal(profile.quotaStatus, 'unknown');
  assert.equal(profile.remainingFraction, undefined);
  assert.equal(profile.reason, 'expired');
});

test('malformed remainingFraction values degrade to undefined', () => {
  for (const bad of [-0.1, 1.2, Number.NaN, Number.POSITIVE_INFINITY, '0.5', null]) {
    const profile = normalizeModelProfile(
      {
        provider: 'provider-a',
        model: 'model-fast',
        source: 'dsh-quota-board',
        quotaStatus: 'available',
        remainingFraction: bad,
        accountGeneration: 'gen-1',
        observedAt: NOW - 1000,
        validUntil: NOW + HOUR_MS,
      },
      { nowMs: NOW },
    );

    assert.equal(profile.remainingFraction, undefined);
    assert.equal(profile.quotaStatus, 'available');
    assert.equal(profile.quotaTrusted, true);
  }
});

test('boundary remainingFraction 0 and 1 are preserved', () => {
  const zero = normalizeModelProfile(
    {
      provider: 'provider-a',
      model: 'model-fast',
      source: 'dsh-quota-board',
      quotaStatus: 'unavailable',
      remainingFraction: 0,
      accountGeneration: 'gen-1',
      observedAt: NOW - 1000,
      validUntil: NOW + HOUR_MS,
    },
    { nowMs: NOW },
  );
  const full = normalizeModelProfile(
    {
      provider: 'provider-a',
      model: 'model-fast',
      source: 'dsh-quota-board',
      quotaStatus: 'available',
      remainingFraction: 1,
      accountGeneration: 'gen-1',
      observedAt: NOW - 1000,
      validUntil: NOW + HOUR_MS,
    },
    { nowMs: NOW },
  );

  assert.equal(zero.remainingFraction, 0);
  assert.equal(zero.quotaTrusted, true);
  assert.equal(full.remainingFraction, 1);
  assert.equal(full.quotaTrusted, true);
});

test('costWeight <= 0 or non-finite degrades to undefined', () => {
  for (const bad of [0, -1, -0.01, Number.NaN, Number.POSITIVE_INFINITY, '2']) {
    const profile = normalizeModelProfile({
      provider: 'provider-a',
      model: 'model-fast',
      source: 'manual',
      costWeight: bad,
    });
    assert.equal(profile.costWeight, undefined);
  }
});

test('accountGeneration mismatch degrades quota fields and sets reason', () => {
  const profile = normalizeModelProfile(
    {
      provider: 'provider-a',
      model: 'model-pro',
      source: 'dsh-quota-board',
      quotaStatus: 'available',
      remainingFraction: 0.95,
      accountGeneration: 'gen-old',
      observedAt: NOW - 1000,
      validUntil: NOW + HOUR_MS,
      costWeight: 4,
    },
    { nowMs: NOW, expectedAccountGeneration: 'gen-new' },
  );

  assert.equal(profile.quotaStatus, 'unknown');
  assert.equal(profile.remainingFraction, undefined);
  assert.equal(profile.quotaTrusted, false);
  assert.equal(profile.reason, 'account_generation_mismatch');
  assert.equal(profile.costWeight, 4);
  assert.equal(profile.driftMode, 'shadow');
});

test('missing accountGeneration on fresh external record is not quotaTrusted', () => {
  const profile = normalizeModelProfile(
    {
      provider: 'provider-a',
      model: 'model-pro',
      source: 'dsh-quota-board',
      quotaStatus: 'available',
      remainingFraction: 0.8,
      observedAt: NOW - 1000,
      validUntil: NOW + HOUR_MS,
    },
    { nowMs: NOW },
  );

  assert.equal(profile.fresh, true);
  assert.equal(profile.quotaTrusted, false);
  assert.equal(profile.quotaStatus, 'unknown');
  assert.equal(profile.remainingFraction, undefined);
  assert.equal(profile.reason, 'missing_account_generation');
});

test('manual static cost works without timestamps and keeps quota unknown', () => {
  const profile = normalizeModelProfile({
    provider: 'provider-a',
    model: 'model-mid',
    costWeight: 2.5,
    costTier: 'mid',
    capabilityTags: ['reasoning', 'code'],
    intelligenceScore: 88,
    quotaStatus: 'available',
    remainingFraction: 0.9,
  });

  assert.equal(profile.source, 'manual');
  assert.equal(profile.costWeight, 2.5);
  assert.equal(profile.costTier, 'mid');
  assert.deepEqual(profile.capabilityTags, ['reasoning', 'code']);
  assert.equal(profile.intelligenceScore, 88);
  assert.equal(profile.fresh, false);
  assert.equal(profile.quotaStatus, 'unknown');
  assert.equal(profile.remainingFraction, undefined);
  assert.equal(profile.quotaTrusted, false);
  assert.equal(profile.driftState, 'unknown');
  assert.equal(profile.driftMode, 'shadow');
});

test('mergeModelProfiles isolates providers, skips malformed entries, preserves static fields', () => {
  const merged = mergeModelProfiles(
    [
      null,
      { provider: '', model: 'bad' },
      // Manual static profile for provider-a:model-fast
      {
        provider: 'provider-a',
        model: 'model-fast',
        source: 'manual',
        costWeight: 1.2,
        costTier: 'low',
        capabilityTags: ['code'],
        intelligenceScore: 79,
      },
      // Stale external record for provider-a:model-fast
      {
        provider: 'provider-a',
        model: 'model-fast',
        source: 'dsh-quota-board',
        quotaStatus: 'unavailable',
        remainingFraction: 0,
        accountGeneration: 'gen-1',
        observedAt: NOW - 3 * HOUR_MS,
        validUntil: NOW - HOUR_MS,
      },
      // Fresh trusted external record omitting static fields
      {
        provider: 'provider-a',
        model: 'model-fast',
        source: 'dsh-quota-board',
        quotaStatus: 'available',
        remainingFraction: 0.64,
        accountGeneration: 'gen-1',
        observedAt: NOW - 5_000,
        validUntil: NOW + 4 * HOUR_MS,
        driftState: 'normal',
      },
      // Different provider with same model name must remain isolated
      {
        provider: 'provider-b',
        model: 'model-fast',
        source: 'dsh-quota-board',
        quotaStatus: 'tight',
        remainingFraction: 0.12,
        accountGeneration: 'gen-b1',
        observedAt: NOW - 2_000,
        validUntil: NOW + 2 * HOUR_MS,
      },
      // Partial pool entry: static only, no quota record
      {
        provider: 'provider-c',
        model: 'model-slow',
        source: 'manual',
        costWeight: 5,
        costTier: 'high',
      },
    ],
    { nowMs: NOW },
  );

  assert.equal(merged instanceof Map, true);
  assert.equal(merged.size, 3);

  const a = lookupProfile(merged, 'provider-a', 'model-fast');
  assert.equal(a.source, 'merged');
  assert.equal(a.quotaStatus, 'available');
  assert.equal(a.remainingFraction, 0.64);
  assert.equal(a.quotaTrusted, true);
  assert.equal(a.accountGeneration, 'gen-1');
  assert.equal(a.costWeight, 1.2);
  assert.equal(a.costTier, 'low');
  assert.equal(a.intelligenceScore, 79);
  assert.deepEqual(a.capabilityTags, ['code']);
  assert.equal(a.driftState, 'normal');
  assert.equal(a.driftMode, 'shadow');

  const b = lookupProfile(merged, 'provider-b', 'model-fast');
  assert.equal(b.source, 'dsh-quota-board');
  assert.equal(b.accountGeneration, 'gen-b1');
  assert.equal(b.quotaStatus, 'tight');
  assert.equal(b.costWeight, undefined);
  assert.equal(b.intelligenceScore, undefined);
  assert.equal(b.driftMode, 'shadow');

  const c = lookupProfile(merged, 'provider-c', 'model-slow');
  assert.equal(c.quotaStatus, 'unknown');
  assert.equal(c.quotaTrusted, false);
  assert.equal(c.costWeight, 5);
  assert.equal(c.driftMode, 'shadow');

  // lookupProfile also supports plain objects keyed by `${provider}:${model}`
  const plain = Object.fromEntries(merged.entries());
  assert.equal(lookupProfile(plain, 'provider-a', 'model-fast').quotaStatus, 'available');
  assert.equal(lookupProfile(plain, 'provider-z', 'missing'), undefined);
});

test('mergeModelProfiles does not borrow accountGeneration on mismatch', () => {
  const merged = mergeModelProfiles(
    [
      {
        provider: 'provider-a',
        model: 'model-pro',
        source: 'manual',
        costWeight: 3,
      },
      {
        provider: 'provider-a',
        model: 'model-pro',
        source: 'dsh-quota-board',
        quotaStatus: 'available',
        remainingFraction: 0.9,
        accountGeneration: 'gen-old',
        observedAt: NOW - 1000,
        validUntil: NOW + HOUR_MS,
      },
    ],
    { nowMs: NOW, expectedAccountGeneration: 'gen-new' },
  );

  const profile = lookupProfile(merged, 'provider-a', 'model-pro');
  assert.equal(profile.quotaStatus, 'unknown');
  assert.equal(profile.remainingFraction, undefined);
  assert.equal(profile.quotaTrusted, false);
  assert.equal(profile.reason, 'account_generation_mismatch');
  assert.equal(profile.costWeight, 3);
});

// ---------------------------------------------------------------------------
// capacity-ledger.js tests
// ---------------------------------------------------------------------------

test('capacityKey formats provider, accountGeneration, and windowId with NUL separator', () => {
  assert.equal(capacityKey('provider-a', 'gen-1'), 'provider-a\0gen-1\0default');
  assert.equal(capacityKey('provider-a', 'gen-1', 'win-5m'), 'provider-a\0gen-1\0win-5m');
});

test('ledger with cap=2 enforces atomic reserve, reject 3rd, and release unstarted', () => {
  const key = capacityKey('provider-a', 'gen-1', 'win-1');
  const ledger = createBatchCapacityLedger({ capacityByKey: { [key]: 2 } });

  assert.deepEqual(ledger.status(key), {
    capacityStatus: 'available',
    cap: 2,
    inUse: 0,
    remaining: 2,
  });

  const can1 = ledger.canReserve(key);
  assert.equal(can1.ok, true);
  assert.equal(can1.remaining, 2);
  // canReserve must be read-only
  assert.equal(ledger.status(key).inUse, 0);

  const r1 = ledger.reserve(key);
  assert.equal(r1.ok, true);
  assert.equal(r1.remaining, 1);
  assert.equal(typeof r1.reservationId, 'string');

  const r2 = ledger.reserve(key);
  assert.equal(r2.ok, true);
  assert.equal(r2.remaining, 0);
  assert.equal(r2.capacityStatus, 'exhausted');

  const r3 = ledger.reserve(key);
  assert.equal(r3.ok, false);
  assert.equal(r3.reason, 'capacity_exhausted');
  assert.equal(r3.remaining, 0);
  assert.equal(r3.reservationId, undefined);

  assert.equal(ledger.release(r1.reservationId), true);
  assert.deepEqual(ledger.status(key), {
    capacityStatus: 'available',
    cap: 2,
    inUse: 1,
    remaining: 1,
  });

  const r4 = ledger.reserve(key);
  assert.equal(r4.ok, true);
  assert.equal(r4.remaining, 0);
});

test('markStarted then release does NOT free capacity and duplicate release is idempotent', () => {
  const key = capacityKey('provider-a', 'gen-1', 'win-2');
  const ledger = createBatchCapacityLedger({ capacityByKey: new Map([[key, 2]]) });

  const r1 = ledger.reserve(key);
  const r2 = ledger.reserve(key);

  assert.equal(ledger.markStarted(r1.reservationId), true);
  assert.equal(ledger.release(r1.reservationId), false);
  assert.equal(ledger.status(key).inUse, 2);
  assert.equal(ledger.status(key).remaining, 0);

  // Duplicate release on unstarted reservation is strictly idempotent
  assert.equal(ledger.release(r2.reservationId), true);
  assert.equal(ledger.release(r2.reservationId), false);
  assert.equal(ledger.release(r2.reservationId), false);
  assert.equal(ledger.status(key).inUse, 1);
  assert.equal(ledger.status(key).remaining, 1);
  // Once released, markStarted/markIndeterminate must be no-ops
  assert.equal(ledger.markStarted(r2.reservationId), false);
  assert.equal(ledger.markIndeterminate(r2.reservationId), false);
});

test('markIndeterminate keeps capacity occupied and release is a no-op', () => {
  const key = capacityKey('provider-a', 'gen-1', 'win-3');
  const ledger = createBatchCapacityLedger({ capacityByKey: { [key]: 1 } });

  const r1 = ledger.reserve(key);
  assert.equal(ledger.markIndeterminate(r1.reservationId), true);
  assert.equal(ledger.markStarted(r1.reservationId), false);
  assert.equal(ledger.release(r1.reservationId), false);

  assert.deepEqual(ledger.status(key), {
    capacityStatus: 'exhausted',
    cap: 1,
    inUse: 1,
    remaining: 0,
  });

  const retry = ledger.reserve(key);
  assert.equal(retry.ok, false);
  assert.equal(retry.reason, 'capacity_exhausted');
});

test('releaseBatch only rolls back reservations still in reserved state', () => {
  const key = capacityKey('provider-a', 'gen-1', 'win-4');
  const ledger = createBatchCapacityLedger({ capacityByKey: { [key]: 3 } });

  const r1 = ledger.reserve(key);
  const r2 = ledger.reserve(key);
  const r3 = ledger.reserve(key);

  assert.equal(ledger.markStarted(r1.reservationId), true);
  assert.equal(ledger.markIndeterminate(r2.reservationId), true);

  const released = ledger.releaseBatch([
    r1.reservationId,
    r2.reservationId,
    r3.reservationId,
    'non-existent-id',
  ]);

  assert.equal(released, 1);
  assert.deepEqual(ledger.status(key), {
    capacityStatus: 'available',
    cap: 3,
    inUse: 2,
    remaining: 1,
  });
});

test('separate ledgers and separate keys are strictly isolated', () => {
  const keyA = capacityKey('provider-a', 'gen-1', 'win-1');
  const keyB = capacityKey('provider-a', 'gen-2', 'win-1');
  const ledger1 = createBatchCapacityLedger({ capacityByKey: { [keyA]: 1, [keyB]: 1 } });
  const ledger2 = createBatchCapacityLedger({ capacityByKey: { [keyA]: 1, [keyB]: 1 } });

  assert.equal(ledger1.reserve(keyA).ok, true);
  assert.equal(ledger1.reserve(keyA).ok, false);
  // Different accountGeneration key unaffected
  assert.equal(ledger1.reserve(keyB).ok, true);
  // Separate batch ledger unaffected
  assert.equal(ledger2.reserve(keyA).ok, true);
});

test('unknown or invalid cap returns capacityStatus unknown', () => {
  const missingKey = capacityKey('provider-x', 'gen-1', 'win-1');
  const badCapKey = capacityKey('provider-y', 'gen-1', 'win-1');
  const ledger = createBatchCapacityLedger({
    capacityByKey: {
      [badCapKey]: 1.5,
      neg: -2,
      nan: Number.NaN,
      str: '2',
    },
  });

  for (const key of [missingKey, badCapKey, 'neg', 'nan', 'str']) {
    const can = ledger.canReserve(key);
    assert.equal(can.ok, true);
    assert.equal(can.capacityStatus, 'unknown');
    assert.equal(can.reason, 'capacity_unknown');

    const res = ledger.reserve(key);
    assert.equal(res.ok, true);
    assert.equal(res.capacityStatus, 'unknown');
    assert.equal(res.reason, 'capacity_unknown');

    const st = ledger.status(key);
    assert.equal(st.capacityStatus, 'unknown');
    assert.equal(st.cap, undefined);
    assert.equal(st.remaining, undefined);
  }
});

test('invalid costUnit values are rejected cleanly', () => {
  const key = capacityKey('provider-a', 'gen-1', 'win-1');
  const ledger = createBatchCapacityLedger({ capacityByKey: { [key]: 5 } });

  for (const badUnit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1']) {
    const can = ledger.canReserve(key, badUnit);
    assert.equal(can.ok, false);
    assert.equal(can.reason, 'invalid_cost_unit');

    const res = ledger.reserve(key, badUnit);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_cost_unit');
  }
  assert.equal(ledger.status(key).inUse, 0);
});

console.log(JSON.stringify({ passed, failed, total: passed + failed }));
if (failed > 0) {
  process.exit(1);
}
