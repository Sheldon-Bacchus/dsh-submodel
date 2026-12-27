#!/usr/bin/env node
/**
 * 统一 5 档模型池 MVP 与 Quickstart 离线回归（覆盖 AC-01～AC-12 核心契约）。
 * 仅使用中性合成模型名，不联网、不读真实 profile。
 */
import assert from 'node:assert/strict';
import {
  MODEL_TIERS,
  DEFAULT_EXPERT_ROLES,
  validateModelPool,
  normalizeModelPool,
  resolveTargetTier,
  filterPoolCandidates,
  rankCandidates,
  checkFourAxisProtection,
  evaluateAuthorizationView,
  resolveUnifiedDelegation,
  computeRoutingRevision,
  watchdogClassForRole,
} from '../../lib/policy.js';
import {
  Config,
  readModelPool,
  readTeamCards,
  readExecutor,
  executorConfigured,
  routingSnapshot,
} from '../../lib/config.js';
import { DEFAULT_TEAM_CARDS, previewTeamCard } from '../../lib/cards.js';
import { normalizeModelProfile, mergeModelProfiles } from '../../lib/profile-adapter.js';
import { createBatchCapacityLedger, capacityKey } from '../../lib/capacity-ledger.js';

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error?.message ?? String(error) });
  }
}

const NOW_MS = Date.UTC(2026, 11, 27, 2, 0, 0);
const MINIMAL_DUAL_TIER_POOL = {
  defaultTier: 'core-low',
  paidBeforeFallback: false,
  rows: [
    { provider: 'provider-a', model: 'model-fast', tier: 'core-low', defaultEffort: 'medium', preferred: false, protected: false, costWeight: 1 },
    { provider: 'provider-b', model: 'model-strong', tier: 'core-high', defaultEffort: 'high', preferred: false, protected: false, costWeight: 4 },
  ],
};

test('AC-01: 5-tier constants, minimal dual-tier boot, integrator fallback, and edge-rescue tier_unconfigured', () => {
  assert.deepEqual(MODEL_TIERS, ['edge-fast', 'core-low', 'core-mid', 'core-high', 'edge-rescue']);
  const pool = normalizeModelPool({ modelPool: MINIMAL_DUAL_TIER_POOL });
  assert.equal(pool.poolSource, 'pool');
  const integrator = DEFAULT_EXPERT_ROLES.find(r => r.id === 'integrator');
  const intTier = resolveTargetTier(integrator, pool);
  assert.equal(intTier.ok, true);
  assert.equal(intTier.requestedTier, 'core-mid');
  assert.equal(intTier.resolvedTier, 'core-low');
  assert.equal(intTier.tierFallbackReason, 'tier_unconfigured_builtin_fallback');
  const rescue = DEFAULT_EXPERT_ROLES.find(r => r.id === 'rescue');
  const rescueTier = resolveTargetTier(rescue, pool);
  assert.equal(rescueTier.ok, false);
  assert.equal(rescueTier.code, 'tier_unconfigured');
  assert.equal(watchdogClassForRole(rescue), 'rescue');
  const custom = { id: 'custom-mid', builtIn: false, defaultTier: 'core-mid' };
  const customTier = resolveTargetTier(custom, pool);
  assert.equal(customTier.ok, false);
  assert.equal(customTier.code, 'tier_unconfigured');
});

test('AC-01: validateModelPool rejects bare [], null, bad tier, and global routeKey duplicates while keeping explicit empty', () => {
  assert.equal(validateModelPool('legacy'), 'legacy');
  const empty = validateModelPool({ defaultTier: 'core-low', rows: [], paidBeforeFallback: false });
  assert.deepEqual(empty.rows, []);
  const normEmpty = normalizeModelPool({
    modelPool: empty,
    modelGroups: { executors: [{ provider: 'provider-a', model: 'legacy-exec' }], experts: [] },
  });
  assert.equal(normEmpty.poolSource, 'pool');
  assert.equal(normEmpty.rows.length, 0, 'explicit empty pool must not resurrect legacy groups');
  assert.equal(executorConfigured({ modelPool: empty, modelGroups: { executors: [{ provider: 'provider-a', model: 'legacy-exec' }], experts: [] } }), false);
  assert.throws(() => validateModelPool([]), /modelPoolInvalid/);
  assert.throws(() => validateModelPool(null), /modelPoolInvalid/);
  assert.throws(() => validateModelPool({ defaultTier: 'bogus', rows: [] }), /tierInvalid/);
  assert.throws(() => validateModelPool({
    defaultTier: 'core-low',
    rows: [
      { provider: 'provider-a', model: 'same', tier: 'core-low' },
      { provider: 'provider-a', model: 'same', tier: 'core-high' },
    ],
  }), /modelPoolDuplicate/);
});

test('AC-02: legacy cross-group multi-members preserved with collision detection & economyRoutes excluded', () => {
  const legacyGroups = {
    executors: [{ provider: 'provider-a', model: 'shared-model', reasoningEffort: 'low' }],
    experts: [{ provider: 'provider-a', model: 'shared-model', reasoningEffort: 'xhigh' }],
  };
  const pool = normalizeModelPool({ modelPool: 'legacy', modelGroups: legacyGroups });
  assert.equal(pool.poolSource, 'groups');
  assert.equal(pool.rows.length, 2);
  assert.equal(pool.collisions.length, 1);
  assert.deepEqual(pool.collisions[0].tiers, ['core-low', 'core-high']);
  const ecoSnap = { modelPool: MINIMAL_DUAL_TIER_POOL, economyRoutes: [{ provider: 'provider-eco', model: 'eco-only' }] };
  const ecoAttempt = resolveUnifiedDelegation({ provider: 'provider-eco', model: 'eco-only' }, ecoSnap, { nowMs: NOW_MS });
  assert.equal(ecoAttempt.ok, false);
  assert.equal(ecoAttempt.error.code, 'route_not_configured');
});

test('AC-02: Config schema double-serialization preserves legacy vs explicit empty and pool-aware readExecutor', () => {
  const parsedDefault = Config({});
  assert.equal(readModelPool(parsedDefault), 'legacy');
  assert.equal(readTeamCards(parsedDefault), 'defaults');
  const parsedPool = Config({ modelPool: MINIMAL_DUAL_TIER_POOL });
  assert.equal(executorConfigured(parsedPool), true);
  assert.equal(readExecutor(parsedPool).provider, 'provider-a');
  const snap1 = routingSnapshot({ modelPool: MINIMAL_DUAL_TIER_POOL, expertRoles: 'defaults' });
  const snap2 = routingSnapshot({ modelPool: MINIMAL_DUAL_TIER_POOL, expertRoles: 'defaults', teamCards: { cards: [] } });
  assert.notEqual(snap1.revision, snap2.revision, 'teamCards change must change revision');
  const revDefault = computeRoutingRevision({ modelPool: MINIMAL_DUAL_TIER_POOL });
  const revWithEmptyCards = computeRoutingRevision({ modelPool: MINIMAL_DUAL_TIER_POOL, teamCards: { cards: [] } });
  assert.notEqual(revDefault, revWithEmptyCards);
});

test('AC-03/D-02: fixed role order with planner defaultEffort high and layered role error codes', () => {
  assert.equal(DEFAULT_EXPERT_ROLES[0].id, 'planner');
  assert.equal(DEFAULT_EXPERT_ROLES[0].defaultEffort, 'high');
  assert.equal(DEFAULT_EXPERT_ROLES[8].id, 'rescue');
  const snap = { modelPool: MINIMAL_DUAL_TIER_POOL, expertRoles: DEFAULT_EXPERT_ROLES };
  const planner = resolveUnifiedDelegation({ role: 'planner' }, snap, { nowMs: NOW_MS, authorizationView: new Set(['provider-b:model-strong']) });
  assert.equal(planner.ok, true);
  assert.equal(planner.appliedEffort, 'high');
  assert.equal(planner.observedModel, 'unknown');
  assert.equal(planner.modelApplied, 'unknown');
  const unknown = resolveUnifiedDelegation({ role: 'does_not_exist' }, snap, { nowMs: NOW_MS });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.activationCount, 0);
  assert.equal(unknown.clarification.code, 'CLARIFICATION_REQUIRED');
  assert(Array.isArray(unknown.clarification.choices) && unknown.clarification.choices.includes('planner'));
  const badFmt = resolveUnifiedDelegation({ role: '   ' }, snap, { nowMs: NOW_MS });
  assert.equal(badFmt.error.code, 'role_invalid');
  const corrupt = resolveUnifiedDelegation({ role: 'planner' }, { modelPool: MINIMAL_DUAL_TIER_POOL, expertRoles: null }, { nowMs: NOW_MS });
  assert.equal(corrupt.error.code, 'roles_invalid');
});

test('AC-04/D-06: deterministic ranking tuple and fresh trusted unavailable hard-rejects without hint resurrection', () => {
  const candidates = [
    { provider: 'provider-a', model: 'm-1', tier: 'core-high', preferred: false, rankIndex: 0, costWeight: 2, profile: { quotaTrusted: true, fresh: true, quotaStatus: 'available', remainingFraction: 0.4, costWeight: 2 } },
    { provider: 'provider-b', model: 'm-2', tier: 'core-high', preferred: true, rankIndex: 1, costWeight: 1, profile: { quotaTrusted: true, fresh: true, quotaStatus: 'available', remainingFraction: 0.8, costWeight: 1 } },
  ];
  const off = rankCandidates(candidates, { paidBeforeFallback: false, preferHeterogeneous: false });
  assert.equal(off[0].model, 'm-2', 'higher headroom/cost score wins when preferred flag disabled');
  const on = rankCandidates([
    { ...candidates[0], preferred: true, profile: { quotaTrusted: true, fresh: true, quotaStatus: 'available', remainingFraction: 0.1, costWeight: 2 } },
    { ...candidates[1], preferred: false },
  ], { paidBeforeFallback: true });
  assert.equal(on[0].model, 'm-1', 'paidBeforeFallback prioritizes explicit preferred=true');

  const profiles = mergeModelProfiles([
    { provider: 'provider-a', model: 'model-fast', source: 'dsh-quota-board', accountGeneration: 'acct-1', observedAt: NOW_MS - 1000, validUntil: NOW_MS + 60_000, quotaStatus: 'unavailable', remainingFraction: 0 },
  ], { nowMs: NOW_MS, expectedAccountGeneration: 'acct-1' });
  const locked = filterPoolCandidates(
    [{ provider: 'provider-a', model: 'model-fast' }],
    { profileMap: profiles, availabilitySnapshot: { isAvailable: () => true }, nowMs: NOW_MS, locked: true },
  );
  assert.equal(locked.ok, false);
  assert.equal(locked.code, 'quota_unavailable', 'fresh exact unavailable hard-rejects even if legacy hint says available');

  const stale = normalizeModelProfile(
    { provider: 'provider-a', model: 'model-fast', source: 'dsh-quota-board', accountGeneration: 'acct-1', observedAt: NOW_MS - 120_000, validUntil: NOW_MS - 1, quotaStatus: 'unavailable' },
    { nowMs: NOW_MS, expectedAccountGeneration: 'acct-1' },
  );
  const notBlocked = filterPoolCandidates(
    [{ provider: 'provider-a', model: 'model-fast' }],
    { profileMap: new Map([['provider-a:model-fast', stale]]), nowMs: NOW_MS },
  );
  assert.equal(notBlocked.ok, true, 'stale profile must not circuit-break');
});

test('AC-05/AC-06: four-axis protection, split hostAuthorization, and economize inherit path', () => {
  const prot = checkFourAxisProtection({
    matchingRows: [{ provider: 'provider-z', model: 'm-z', tier: 'edge-rescue', protected: true }],
    tier: 'edge-rescue',
    role: { id: 'custom', protected: false },
    requestedEffort: 'low',
    effortPolicy: { protectedEfforts: ['xhigh', 'max'], protectedTiers: ['edge-rescue'], protectRescueRole: true, preferHeterogeneousReview: true },
    allowProtected: 'true',
  });
  assert.equal(prot.ok, false, 'non-boolean allowProtected rejected');
  assert.equal(prot.axes.tierProtected, true);
  assert.equal(prot.axes.modelRowProtected, true);
  const released = checkFourAxisProtection({
    matchingRows: [{ provider: 'provider-z', model: 'm-z', tier: 'edge-rescue', protected: true }],
    tier: 'edge-rescue',
    requestedEffort: 'low',
    effortPolicy: { protectedEfforts: ['max'], protectedTiers: ['edge-rescue'] },
    allowProtected: true,
  });
  assert.equal(released.ok, true);
  assert.equal(released.released, true);

  const authDenied = evaluateAuthorizationView({
    route: { provider: 'provider-a', model: 'model-fast' },
    pluginConfigured: true,
    authorizationView: new Set(['provider-b:model-strong']),
    catalogView: new Set(['provider-a:model-fast']),
  });
  assert.equal(authDenied.hostAuthorization, 'denied');
  assert.equal(authDenied.catalogKnown, true);

  const authUnknown = evaluateAuthorizationView({
    route: { provider: 'provider-a', model: 'model-fast' },
    pluginConfigured: true,
  });
  assert.equal(authUnknown.hostAuthorization, 'unknown');

  const inherit = resolveUnifiedDelegation({}, { modelPool: MINIMAL_DUAL_TIER_POOL, expertRoles: DEFAULT_EXPERT_ROLES }, { mode: 'economize', nowMs: NOW_MS });
  assert.equal(inherit.ok, true);
  assert.equal(inherit.selectionSource, 'inherit');
});

test('AC-07/AC-09/AC-12: end-to-end TeamCardPreview + Profile + Ledger integration (zero activation)', () => {
  const snap = routingSnapshot({ modelPool: MINIMAL_DUAL_TIER_POOL, expertRoles: 'defaults' });
  const profiles = mergeModelProfiles([
    { provider: 'provider-a', model: 'model-fast', source: 'dsh-quota-board', accountGeneration: 'gen-1', observedAt: NOW_MS - 1000, validUntil: NOW_MS + 3_600_000, quotaStatus: 'available', remainingFraction: 0.9, costWeight: 1 },
    { provider: 'provider-b', model: 'model-strong', source: 'dsh-quota-board', accountGeneration: 'gen-1', observedAt: NOW_MS - 1000, validUntil: NOW_MS + 3_600_000, quotaStatus: 'tight', remainingFraction: 0.3, costWeight: 4 },
  ], { nowMs: NOW_MS, expectedAccountGeneration: 'gen-1' });
  const parallel = DEFAULT_TEAM_CARDS.find(c => c.id === 'card-parallel-dev');
  const preview = previewTeamCard(parallel, snap, {
    scopeBindings: { $frontend: 'src/ui', $backend: 'src/api', $integration: 'src/main' },
    previewSlot: (slot) => resolveUnifiedDelegation({ role: slot.role }, snap, {
      nowMs: NOW_MS,
      profileMap: profiles,
      authorizationView: new Set(['provider-a:model-fast', 'provider-b:model-strong']),
      policyOnly: true,
    }),
  });
  assert.equal(preview.policyOnly, true);
  assert.equal(preview.activationCount, 0);
  assert.equal(preview.writeScopeConflicts.length, 0);
  assert.equal(preview.unresolvedScopes.length, 0);
  assert.equal(preview.estimatedTotalCostWeight, 7);

  const key = capacityKey('provider-a', 'gen-1', '5h');
  const ledger = createBatchCapacityLedger({ capacityByKey: { [key]: 2 } });
  const r1 = ledger.reserve(key, 1);
  const r2 = ledger.reserve(key, 1);
  const r3 = ledger.reserve(key, 1);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, false);
  ledger.markStarted(r1.reservationId);
  ledger.release(r1.reservationId);
  assert.equal(ledger.reserve(key, 1).ok, false, 'started reservation must not free capacity');
  ledger.release(r2.reservationId);
  ledger.release(r2.reservationId);
  assert.equal(ledger.reserve(key, 1).ok, true, 'unstarted release is idempotent and frees 1 slot');
});

const failed = results.filter(r => !r.ok);
console.log(JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2));
if (failed.length > 0) process.exit(1);
