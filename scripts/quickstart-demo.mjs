#!/usr/bin/env node
/**
 * Quickstart Demo：离线演示统一 5 档模型池 + D-02 planner=high + D-06 额度硬熔断 +
 * 4 张队形卡片零激活预览 + BatchCapacityLedger 并发预扣状态机。
 * 使用全中性占位路由，不联网、不读取真实 profile。
 *
 * 运行方式：node scripts/quickstart-demo.mjs
 */
import {
  DEFAULT_EXPERT_ROLES,
  resolveUnifiedDelegation,
} from '../lib/policy.js';
import { routingSnapshot } from '../lib/config.js';
import { DEFAULT_TEAM_CARDS, previewTeamCard } from '../lib/cards.js';
import { mergeModelProfiles } from '../lib/profile-adapter.js';
import { createBatchCapacityLedger, capacityKey } from '../lib/capacity-ledger.js';

const nowMs = Date.UTC(2026, 11, 27, 2, 0, 0);
const snapshot = routingSnapshot({
  modelPool: {
    defaultTier: 'core-low',
    paidBeforeFallback: true,
    rows: [
      { provider: 'provider-a', model: 'model-fast', tier: 'core-low', defaultEffort: 'medium', preferred: true, protected: false, costWeight: 1 },
      { provider: 'provider-a', model: 'model-balanced', tier: 'core-mid', defaultEffort: 'high', preferred: false, protected: false, costWeight: 2 },
      { provider: 'provider-b', model: 'model-strong', tier: 'core-high', defaultEffort: 'high', preferred: true, protected: false, costWeight: 4 },
      { provider: 'provider-c', model: 'model-rescue', tier: 'edge-rescue', defaultEffort: 'xhigh', preferred: false, protected: true, costWeight: 8 },
    ],
  },
  effortPolicy: {
    protectedEfforts: ['xhigh', 'max'],
    protectedTiers: ['edge-rescue'],
    protectRescueRole: true,
    preferHeterogeneousReview: true,
  },
  expertRoles: 'defaults',
});

const authAllowed = new Set([
  'provider-a:model-fast',
  'provider-a:model-balanced',
  'provider-b:model-strong',
  'provider-c:model-rescue',
]);

const profiles = mergeModelProfiles([
  { provider: 'provider-a', model: 'model-fast', source: 'dsh-quota-board', accountGeneration: 'acct-demo', observedAt: nowMs - 2000, validUntil: nowMs + 3_600_000, quotaStatus: 'available', remainingFraction: 0.85, costWeight: 1, driftState: 'normal' },
  { provider: 'provider-a', model: 'model-balanced', source: 'dsh-quota-board', accountGeneration: 'acct-demo', observedAt: nowMs - 2000, validUntil: nowMs + 3_600_000, quotaStatus: 'available', remainingFraction: 0.65, costWeight: 2, driftState: 'shadow' },
  { provider: 'provider-b', model: 'model-strong', source: 'dsh-quota-board', accountGeneration: 'acct-demo', observedAt: nowMs - 2000, validUntil: nowMs + 3_600_000, quotaStatus: 'tight', remainingFraction: 0.25, costWeight: 4, driftState: 'shadow' },
  { provider: 'provider-c', model: 'model-rescue', source: 'dsh-quota-board', accountGeneration: 'acct-demo', observedAt: nowMs - 2000, validUntil: nowMs + 3_600_000, quotaStatus: 'available', remainingFraction: 0.90, costWeight: 8, driftState: 'unknown' },
], { nowMs, expectedAccountGeneration: 'acct-demo' });

const previewSlot = (slot) => resolveUnifiedDelegation(
  { role: slot.role },
  snapshot,
  { nowMs, profileMap: profiles, authorizationView: authAllowed, policyOnly: true },
);

console.log('=== dsh-submodel Unified 5-Tier Pool MVP Quickstart ===');
console.log('Snapshot revision:', snapshot.revision);
console.log('Built-in roles:', DEFAULT_EXPERT_ROLES.map(r => `${r.id}(${r.defaultEffort})`).join(', '));

console.log('\n--- 1. D-02 planner (high) vs rescue (4-axis protected) ---');
const planner = previewSlot({ role: 'planner' });
const rescueBlocked = previewSlot({ role: 'rescue' });
console.log('planner  ->', { ok: planner.ok, route: planner.route, tier: planner.resolvedTier, effort: planner.appliedEffort, protected: planner.effectiveProtected, hostAuth: planner.hostAuthorization });
console.log('rescue   ->', { ok: rescueBlocked.ok, route: rescueBlocked.route, tier: rescueBlocked.resolvedTier, effort: rescueBlocked.appliedEffort, reasons: rescueBlocked.reasons });

console.log('\n--- 2. D-06 fresh exact unavailable hard-reject ---');
const exhaustedProfiles = mergeModelProfiles([
  { provider: 'provider-a', model: 'model-fast', source: 'dsh-quota-board', accountGeneration: 'acct-demo', observedAt: nowMs - 1000, validUntil: nowMs + 60_000, quotaStatus: 'unavailable', remainingFraction: 0 },
], { nowMs, expectedAccountGeneration: 'acct-demo' });
const hardRejected = resolveUnifiedDelegation(
  { provider: 'provider-a', model: 'model-fast' },
  snapshot,
  { nowMs, profileMap: exhaustedProfiles, availabilitySnapshot: { isAvailable: () => true }, authorizationView: authAllowed },
);
console.log('locked exhausted ->', { ok: hardRejected.ok, code: hardRejected.error?.code, activationCount: hardRejected.activationCount });

console.log('\n--- 3. Four Built-in Team Cards (zero-activation preview) ---');
for (const card of DEFAULT_TEAM_CARDS) {
  const preview = previewTeamCard(card, snapshot, {
    scopeBindings: { $module: 'src/feature', $frontend: 'src/ui', $backend: 'src/api', $integration: 'src/app' },
    previewSlot,
  });
  console.log(`- ${card.id} [${preview.mode}] cost=${preview.estimatedTotalCostWeight} (known=${preview.knownCostWeightSum}, unknown=${preview.unknownCount}) confirm=${preview.requiresConfirmation} conditional=${preview.conditionalSlots.length} conflicts=${preview.writeScopeConflicts.length}`);
}

console.log('\n--- 4. BatchCapacityLedger (cap=2) ---');
const key = capacityKey('provider-a', 'acct-demo', '5h');
const ledger = createBatchCapacityLedger({ capacityByKey: { [key]: 2 } });
const a = ledger.reserve(key, 1);
const b = ledger.reserve(key, 1);
const c = ledger.reserve(key, 1);
ledger.markStarted(a.reservationId);
ledger.release(a.reservationId);
ledger.release(b.reservationId);
const statusAfterReleases = ledger.status(key);
const d = ledger.reserve(key, 1);
console.log({
  reserve1: a.ok,
  reserve2: b.ok,
  reserve3: c.reason,
  statusAfterStartedReleaseAndUnstartedRelease: statusAfterReleases,
  reserve4: d.ok,
  statusAfterReserve4: ledger.status(key),
});
