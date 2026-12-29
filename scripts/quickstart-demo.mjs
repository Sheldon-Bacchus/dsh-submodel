#!/usr/bin/env node
/**
 * Quickstart Demo：离线演示统一 5 档模型池（速刷/主力/把关/军师/救火）+
 * D-02 planner=high + D-06 额度硬熔断 + 4 张中文蜂群卡片 + Workbench 卡片视图 +
 * dsh-quota-board 快照解析 + 2-Strike 硬计数 + 一次性 approvalRef 账本 + BatchCapacityLedger。
 * 使用全中性占位路由，不联网、不读取真实 profile。
 *
 * 运行方式：node scripts/quickstart-demo.mjs
 */
import {
  DEFAULT_EXPERT_ROLES,
  TIER_LABELS,
  MODEL_TIERS,
  resolveUnifiedDelegation,
} from '../lib/policy.js';
import { routingSnapshot } from '../lib/config.js';
import { DEFAULT_TEAM_CARDS, previewTeamCard, buildWorkbenchCardView } from '../lib/cards.js';
import { parseQuotaBoardSnapshot, quotaHealthBadge } from '../lib/quota-board.js';
import { createStrikeTracker } from '../lib/strike-tracker.js';
import { computePlanHash, createApprovalLedger, mintApprovalRef, verifyAndConsumeApprovalRef } from '../lib/approval.js';
import { createBatchCapacityLedger, capacityKey } from '../lib/capacity-ledger.js';

const nowMs = Date.UTC(2026, 11, 27, 2, 0, 0);
const snapshot = routingSnapshot({
  modelPool: {
    defaultTier: 'work',
    paidBeforeFallback: true,
    rows: [
      { provider: 'provider-a', model: 'model-fast', tier: 'work', defaultEffort: 'medium', preferred: true, protected: false, costWeight: 1 },
      { provider: 'provider-a', model: 'model-balanced', tier: 'check', defaultEffort: 'high', preferred: false, protected: false, costWeight: 2 },
      { provider: 'provider-b', model: 'model-strong', tier: 'think', defaultEffort: 'high', preferred: true, protected: false, costWeight: 4 },
      { provider: 'provider-c', model: 'model-rescue', tier: 'rescue', defaultEffort: 'xhigh', preferred: false, protected: true, costWeight: 8 },
    ],
  },
  effortPolicy: {
    protectedEfforts: ['xhigh', 'max'],
    protectedTiers: ['rescue'],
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

const quotaBoard = parseQuotaBoardSnapshot({
  schemaVersion: 1,
  observedAt: new Date(nowMs - 2000).toISOString(),
  providers: [
    { provider: 'provider-a', status: 'available', source: 'plugin_cache', observedAt: new Date(nowMs - 2000).toISOString(), stale: false, accountGeneration: 'acct-demo', windows: { fiveHour: { remainingFraction: 0.85, windowSeconds: 18000 } } },
    { provider: 'provider-b', status: 'available', source: 'plugin_cache', observedAt: new Date(nowMs - 2000).toISOString(), stale: false, accountGeneration: 'acct-demo', windows: { fiveHour: { remainingFraction: 0.15, windowSeconds: 18000 } } },
    { provider: 'provider-c', status: 'available', source: 'plugin_cache', observedAt: new Date(nowMs - 2000).toISOString(), stale: false, accountGeneration: 'acct-demo', windows: { fiveHour: { remainingFraction: 0.90, windowSeconds: 18000 } } },
  ],
}, {
  nowMs,
  routes: [
    { provider: 'provider-a', model: 'model-fast' },
    { provider: 'provider-a', model: 'model-balanced' },
    { provider: 'provider-b', model: 'model-strong' },
    { provider: 'provider-c', model: 'model-rescue' },
  ],
});

const previewSlot = (slot) => resolveUnifiedDelegation(
  { role: slot.role },
  snapshot,
  { nowMs, profileMap: quotaBoard.profiles, authorizationView: authAllowed, policyOnly: true },
);

console.log('=== dsh-swarm-system 统一五档真机制 MVP Quickstart ===');
console.log('五档名称:', MODEL_TIERS.map(t => `${TIER_LABELS[t].zh}(${t})`).join(' / '));
console.log('Snapshot revision:', snapshot.revision);
console.log('内置角色:', DEFAULT_EXPERT_ROLES.map(r => `${r.id}(${r.defaultEffort})`).join(', '));

console.log('\n--- 1. D-02 planner (军师/high) vs rescue (救火/四轴保护) ---');
const planner = previewSlot({ role: 'planner' });
const rescueBlocked = previewSlot({ role: 'rescue' });
console.log('planner  ->', { ok: planner.ok, route: planner.route, tier: `${TIER_LABELS[planner.resolvedTier].zh}(${planner.resolvedTier})`, effort: planner.appliedEffort, quota: quotaHealthBadge(quotaBoard.profiles.get('provider-b:model-strong')).labelZh });
console.log('rescue   ->', { ok: rescueBlocked.ok, route: rescueBlocked.route, tier: `${TIER_LABELS[rescueBlocked.resolvedTier].zh}(${rescueBlocked.resolvedTier})`, reasons: rescueBlocked.reasons });

console.log('\n--- 2. 直读 dsh-quota-board 额度见底硬熔断 ---');
const exhaustedBoard = parseQuotaBoardSnapshot({
  schemaVersion: 1,
  providers: [
    { provider: 'provider-a', status: 'unavailable', source: 'wham_usage', observedAt: new Date(nowMs - 1000).toISOString(), stale: false, accountGeneration: 'acct-demo', errorCode: 'http429', windows: { fiveHour: { remainingFraction: 0, windowSeconds: 18000 } } },
  ],
}, { nowMs, routes: [{ provider: 'provider-a', model: 'model-fast' }] });
const hardRejected = resolveUnifiedDelegation(
  { provider: 'provider-a', model: 'model-fast' },
  snapshot,
  { nowMs, profileMap: exhaustedBoard.profiles, availabilitySnapshot: { isAvailable: () => true }, authorizationView: authAllowed },
);
console.log('locked exhausted ->', { ok: hardRejected.ok, code: hardRejected.error?.code, activationCount: hardRejected.activationCount });

console.log('\n--- 3. 四张中文蜂群队形卡片 & Workbench 审批视图 ---');
for (const card of DEFAULT_TEAM_CARDS) {
  const preview = previewTeamCard(card, snapshot, {
    scopeBindings: { $module: 'src/feature', $frontend: 'src/ui', $backend: 'src/api', $integration: 'src/app' },
    previewSlot,
  });
  const wb = buildWorkbenchCardView(preview);
  console.log(`- ${wb.title} (${wb.id}) [${wb.mode}] cost=${wb.costSummary.estimatedTotalCostWeight} confirm=${wb.requiresConfirmation} rows=${wb.tasks.length}`);
}

console.log('\n--- 4. 2-Strike 硬计数（超时不计次，两次确认失败才升级弹窗） ---');
const tracker = createStrikeTracker();
const s1 = tracker.record({ taskKey: 'task-1', attemptId: 'att-1', outcome: 'confirmed_failed', provider: 'provider-a', model: 'model-fast', errorSignature: 'E_TEST', reason: '单测未过' });
const sTimeout = tracker.record({ taskKey: 'task-1', attemptId: 'att-t', outcome: 'timeout', provider: 'provider-a', model: 'model-fast', reason: '无回执' });
const s2 = tracker.record({ taskKey: 'task-1', attemptId: 'att-2', outcome: 'confirmed_failed', provider: 'provider-a', model: 'model-fast', errorSignature: 'E_TEST', reason: '仍未过' });
console.log({ after1: s1.strikeCount, afterTimeout: { strike: sTimeout.strikeCount, pending: sTimeout.pendingReconciliationCount }, after2: { strike: s2.strikeCount, escalated: s2.escalated, reason: s2.reason, options: s2.options.map(o => o.id) } });

console.log('\n--- 5. 一次性 approvalRef 账本（防重放） ---');
const tasks = [{ id: 'slot-rescue', taskId: 'slot-rescue', revision: 1, provider: 'provider-c', model: 'model-rescue', role: 'rescue', writeScopes: [] }];
const planHash = computePlanHash(tasks);
const ledger = createApprovalLedger();
const ref = mintApprovalRef({ selectedTasks: tasks, planHash, nowMs, ledger });
console.log({
  firstConsume: verifyAndConsumeApprovalRef({ approvalRef: ref, selectedTasks: tasks, planHash, ledger, nowMs }).ok,
  replayAttempt: verifyAndConsumeApprovalRef({ approvalRef: ref, selectedTasks: tasks, planHash, ledger, nowMs }).code,
});

console.log('\n--- 6. BatchCapacityLedger (cap=2) ---');
const key = capacityKey('provider-a', 'acct-demo', '5h');
const ledgerCap = createBatchCapacityLedger({ capacityByKey: { [key]: 2 } });
const a = ledgerCap.reserve(key, 1);
const b = ledgerCap.reserve(key, 1);
const c = ledgerCap.reserve(key, 1);
ledgerCap.markStarted(a.reservationId);
ledgerCap.release(a.reservationId);
ledgerCap.release(b.reservationId);
const statusAfterReleases = ledgerCap.status(key);
const d = ledgerCap.reserve(key, 1);
console.log({
  reserve1: a.ok,
  reserve2: b.ok,
  reserve3: c.reason,
  statusAfterStartedReleaseAndUnstartedRelease: statusAfterReleases,
  reserve4: d.ok,
  statusAfterReserve4: ledgerCap.status(key),
});
