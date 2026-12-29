#!/usr/bin/env node
/**
 * 统一五档真机制 + C1/H1-H3/M1-M4 回归测试套件（离线、零联网、零真实 profile）。
 * 覆盖：
 * - C1: 损坏 modelPool (null) 绝不复活旧授权集合
 * - H1: 非预览执行遇 hostAuthorization='unknown' 返回 host_auth_unknown
 * - H2: resolveUnifiedDelegation 校验 snapshot.revision 与 expectedRevision
 * - H3: Config schema 完整校验 teamCards（拒绝环/非法 mode/未知依赖）
 * - M1: revisionPayload 裸数组 teamCards 归一为 null
 * - M2: 未传 nowMs 不误触发基于系统时钟的逻辑
 * - M3: pluginConfigured=false 返回结构化 route_not_configured
 * - M4: 可信新鲜 ModelProfile 额度排序严格高于旧 hintVerified
 * - dsh-quota-board 快照解析、429 错误识别、健康徽章
 * - 2-Strike 硬计数器（超时不计次、幂等 attemptId、两次确认失败/同签名升级）
 * - 一次性 approvalRef 账本 + ctx.userQuestions.ask 交互弹窗（额度见底 / 2-Strike / 受保护单次授权）
 * - buildWorkbenchCardView 审批卡片视图投影
 */
import assert from 'node:assert/strict';
import {
  configuredRouteKeys,
  rankCandidates,
  resolveUnifiedDelegation,
  computeRoutingRevision,
  revisionPayload,
  DEFAULT_EXPERT_ROLES,
  TIER_LABELS,
} from '../../lib/policy.js';
import { Config, routingSnapshot, readTeamCards } from '../../lib/config.js';
import { DEFAULT_TEAM_CARDS, previewTeamCard, buildWorkbenchCardView } from '../../lib/cards.js';
import {
  parseQuotaBoardSnapshot,
  resolveQuotaBoardSnapshotPath,
  readQuotaBoardSnapshot,
  evaluateErrorQuotaExhausted,
  quotaHealthBadge,
} from '../../lib/quota-board.js';
import { createStrikeTracker, TWO_STRIKE_OPTIONS } from '../../lib/strike-tracker.js';
import {
  APPROVAL_SOURCE,
  WORKBENCH_CARD_CSS,
  computePlanHash,
  createApprovalLedger,
  mintApprovalRef,
  verifyAndConsumeApprovalRef,
  requestQuotaExhaustedDecision,
  requestTwoStrikeDecision,
  requestProtectedDispatchApproval,
} from '../../lib/approval.js';

const NOW = Date.UTC(2026, 11, 27, 2, 0, 0);
const POOL = {
  defaultTier: 'work',
  paidBeforeFallback: false,
  rows: [
    { provider: 'provider-a', model: 'model-work', tier: 'work', defaultEffort: 'medium', preferred: false, protected: false, costWeight: 1 },
    { provider: 'provider-b', model: 'model-think', tier: 'think', defaultEffort: 'high', preferred: false, protected: false, costWeight: 4 },
  ],
};

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, detail: err?.stack ?? err?.message ?? String(err) });
  }
}

await test('C1: configuredRouteKeys returns empty Set when modelPool is null (no legacy resurrection)', () => {
  const keys = configuredRouteKeys({
    modelPool: null,
    modelGroups: { executors: [{ provider: 'provider-a', model: 'legacy-exec' }], experts: [{ provider: 'provider-b', model: 'legacy-exp' }] },
    executor: { provider: 'provider-a', model: 'legacy-exec' },
    experts: [{ provider: 'provider-b', model: 'legacy-exp' }],
    fallbacks: [{ primary: { provider: 'provider-a', model: 'legacy-exec' }, alternatives: [{ provider: 'provider-c', model: 'fb' }] }],
  });
  assert.equal(keys.size, 0, 'corrupt modelPool (null) must fail-closed with 0 keys');
});

await test('H1: non-policyOnly resolveUnifiedDelegation fails closed on hostAuthorization=unknown', () => {
  const snap = { modelPool: POOL, expertRoles: DEFAULT_EXPERT_ROLES };
  const execAttempt = resolveUnifiedDelegation({ role: 'planner' }, snap, { nowMs: NOW });
  assert.equal(execAttempt.ok, false);
  assert.equal(execAttempt.error.code, 'host_auth_unknown');
  const previewAttempt = resolveUnifiedDelegation({ role: 'planner' }, snap, { nowMs: NOW, policyOnly: true });
  assert.equal(previewAttempt.ok, true);
  assert.equal(previewAttempt.hostAuthorization, 'unknown');
});

await test('H2: resolveUnifiedDelegation validates snapshot.revision and expectedRevision', () => {
  const validSnap = routingSnapshot({ modelPool: POOL, expertRoles: 'defaults' });
  const okRes = resolveUnifiedDelegation({ role: 'planner' }, validSnap, {
    nowMs: NOW,
    authorizationView: new Set(['provider-b:model-think']),
    expectedRevision: validSnap.revision,
    requireRevision: true,
  });
  assert.equal(okRes.ok, true);

  const tampered = { ...validSnap, revision: 'sha256:0000000000000000000000000000000000000000000000000000000000000000' };
  const badRes = resolveUnifiedDelegation({ role: 'planner' }, tampered, {
    nowMs: NOW,
    authorizationView: new Set(['provider-b:model-think']),
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.error.code, 'snapshot_invalid');

  const drifted = resolveUnifiedDelegation({ role: 'planner' }, validSnap, {
    nowMs: NOW,
    authorizationView: new Set(['provider-b:model-think']),
    expectedRevision: 'sha256:different',
  });
  assert.equal(drifted.ok, false);
  assert.equal(drifted.error.code, 'snapshot_drifted');
});

await test('H3: Config rejects cyclic or malformed teamCards at save time', () => {
  assert.throws(() => Config({
    teamCards: {
      cards: [{
        id: 'bad-cycle',
        name: 'Cycle',
        mode: 'serial',
        slots: [
          { slotId: 'a', role: 'researcher', count: 1, when: 'always', writeScopes: [], blockedBy: ['b'] },
          { slotId: 'b', role: 'verifier', count: 1, when: 'always', writeScopes: [], blockedBy: ['a'] },
        ],
      }],
    },
  }));
  assert.throws(() => Config({
    teamCards: { cards: [{ id: 'bad-mode', name: 'Bad', mode: 'teleport', slots: [] }] },
  }));
  const valid = Config({ teamCards: { cards: [] } });
  assert.deepEqual(readTeamCards(valid), { cards: [] });
});

await test('M1: revisionPayload normalizes bare array teamCards to null', () => {
  const payloadArr = revisionPayload({ modelPool: POOL, teamCards: [{ id: 'x' }] });
  const payloadNull = revisionPayload({ modelPool: POOL, teamCards: null });
  assert.equal(payloadArr.teamCards, null);
  assert.equal(computeRoutingRevision({ modelPool: POOL, teamCards: [{ id: 'x' }] }), computeRoutingRevision({ modelPool: POOL, teamCards: null }));
  assert.deepEqual(payloadArr.teamCards, payloadNull.teamCards);
});

await test('M3/M4: route_not_configured error code and trusted profile ranks above hintVerified', () => {
  const snap = { modelPool: POOL, expertRoles: DEFAULT_EXPERT_ROLES };
  const unconf = resolveUnifiedDelegation({ provider: 'provider-x', model: 'missing' }, snap, { nowMs: NOW });
  assert.equal(unconf.ok, false);
  assert.equal(unconf.error.code, 'route_not_configured');

  const ranked = rankCandidates([
    { provider: 'provider-a', model: 'hint-only', tier: 'work', rankIndex: 0, hintVerified: true },
    { provider: 'provider-b', model: 'trusted-profile', tier: 'work', rankIndex: 1, hintVerified: false, profile: { quotaTrusted: true, fresh: true, quotaStatus: 'available', remainingFraction: 0.5, costWeight: 1 } },
  ]);
  assert.equal(ranked[0].model, 'trusted-profile');
  assert.equal(ranked[0].rankTuple.isVerifiedQuota, 2);
  assert.equal(ranked[1].rankTuple.isVerifiedQuota, 1);
});

await test('TIER_LABELS and intuitive Chinese built-in card names', () => {
  assert.deepEqual(
    ['fast', 'work', 'check', 'think', 'rescue'].map((t) => TIER_LABELS[t].zh),
    ['速刷', '主力', '把关', '军师', '救火'],
  );
  assert.deepEqual(
    DEFAULT_TEAM_CARDS.map((c) => c.name),
    ['侦察小队', '单兵开发', '前后端并行队', '高危攻坚队'],
  );
});

await test('quota-board: path precedence, schema v1 parsing, stale safety, 429 detection, and badges', () => {
  assert.equal(resolveQuotaBoardSnapshotPath({ snapshotPath: '/x/snap.json', env: { DSH_QUOTA_BOARD_SNAPSHOT: '/y.json' } }), '/x/snap.json');
  assert.equal(resolveQuotaBoardSnapshotPath({ env: { DSH_QUOTA_BOARD_SNAPSHOT: '/y.json', DSH_HOME: '/home' } }), '/y.json');
  assert.match(resolveQuotaBoardSnapshotPath({ env: { DSH_HOME: '/custom-dsh' } }), /dsh-quota-board[\\/]snapshot\.json$/);

  const missing = readQuotaBoardSnapshot({ readFileSync: () => { const e = new Error('enoent'); e.code = 'ENOENT'; throw e; } });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'snapshot_missing');

  const parsed = parseQuotaBoardSnapshot({
    schemaVersion: 1,
    providers: [
      { provider: 'provider-a', status: 'unavailable', source: 'wham_usage', observedAt: new Date(NOW - 5000).toISOString(), stale: false, accountGeneration: 'acct-1', errorCode: 'http429', accessToken: 'secret-should-drop', windows: { fiveHour: { remainingFraction: 0, windowSeconds: 18000 } } },
      { provider: 'provider-b', status: 'unavailable', source: 'wham_usage', observedAt: new Date(NOW - 60 * 60_000).toISOString(), stale: true, accountGeneration: 'acct-1' },
      { provider: 'provider-c', status: 'available', source: 'plugin_cache', observedAt: new Date(NOW - 1000).toISOString(), stale: false, accountGeneration: 'acct-1', windows: { fiveHour: { remainingFraction: 0.12, windowSeconds: 18000 } } },
    ],
  }, {
    nowMs: NOW,
    routes: [
      { provider: 'provider-a', model: 'm-a' },
      { provider: 'provider-b', model: 'm-b' },
      { provider: 'provider-c', model: 'm-c' },
    ],
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.providers.get('provider-a').accessToken, undefined, 'secrets must be stripped');
  const pA = parsed.profiles.get('provider-a:m-a');
  assert.equal(pA.quotaTrusted, true);
  assert.equal(pA.quotaStatus, 'unavailable');
  assert.equal(quotaHealthBadge(pA).state, 'exhausted');
  const pB = parsed.profiles.get('provider-b:m-b');
  assert.equal(pB.quotaTrusted, false, 'stale snapshot must never circuit-break');
  assert.equal(quotaHealthBadge(pB).state, 'unknown');
  const pC = parsed.profiles.get('provider-c:m-c');
  assert.equal(pC.quotaStatus, 'tight');
  assert.equal(quotaHealthBadge(pC).state, 'tight');

  assert.equal(evaluateErrorQuotaExhausted({ status: 429 }).exhausted, true);
  assert.equal(evaluateErrorQuotaExhausted(new Error('HTTP 429 rate limit exceeded')).exhausted, true);
  assert.equal(evaluateErrorQuotaExhausted(new Error('syntax error')).exhausted, false);
});

await test('strike-tracker: 2-Strike counts distinct confirmed failures only, ignores timeouts & duplicates', () => {
  const tracker = createStrikeTracker();
  const r1 = tracker.record({ taskKey: 't1', attemptId: 'a1', outcome: 'confirmed_failed', provider: 'provider-a', model: 'm1', errorSignature: 'E_FAIL' });
  assert.equal(r1.strikeCount, 1);
  assert.equal(r1.escalated, false);

  const dup = tracker.record({ taskKey: 't1', attemptId: 'a1', outcome: 'confirmed_failed', provider: 'provider-a', model: 'm1', errorSignature: 'E_FAIL' });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.strikeCount, 1);

  const timeout = tracker.record({ taskKey: 't1', attemptId: 'at', outcome: 'timeout', provider: 'provider-a', model: 'm1' });
  assert.equal(timeout.pendingOnly, true);
  assert.equal(timeout.strikeCount, 1, 'timeout must not increment strikes');
  assert.equal(timeout.pendingReconciliationCount, 1);

  const noReceipt = tracker.record({ taskKey: 't1', attemptId: 'anr', outcome: 'no_receipt' });
  assert.equal(noReceipt.strikeCount, 1);
  assert.equal(noReceipt.pendingReconciliationCount, 2);

  const r2 = tracker.record({ taskKey: 't1', attemptId: 'a2', outcome: 'confirmed_failed', provider: 'provider-b', model: 'm2', errorSignature: 'E_FAIL' });
  assert.equal(r2.strikeCount, 2);
  assert.equal(r2.escalated, true);
  assert.equal(r2.reason, 'repeated_error_signature');
  assert.deepEqual(r2.options.map((o) => o.id), TWO_STRIKE_OPTIONS.map((o) => o.id));

  const done = tracker.record({ taskKey: 't1', attemptId: 'a3', outcome: 'completed' });
  assert.equal(done.reset, true);
  assert.equal(tracker.inspect('t1').strikeCount, 0);
});

await test('approval: one-shot approvalRef ledger + replay/expiry/mismatch rejection + userQuestions.ask flows', async () => {
  const tasks = [{ id: 'rescue-1', taskId: 'rescue-1', revision: 1, provider: 'provider-c', model: 'm-rescue', role: 'rescue', writeScopes: [] }];
  const planHash = computePlanHash(tasks);
  const ledger = createApprovalLedger();
  const ref = mintApprovalRef({ id: 'ref-1', selectedTasks: tasks, planHash, nowMs: NOW, ttlMs: 60_000, ledger });
  assert.equal(ref.source, APPROVAL_SOURCE);

  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: ref, selectedTasks: tasks, planHash, ledger, nowMs: NOW + 1000 }).ok, true);
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: ref, selectedTasks: tasks, planHash, ledger, nowMs: NOW + 1000 }).code, 'APPROVAL_REPLAY');

  // Astra 反例回归：① 从未签发的伪造 id 必须拒 (APPROVAL_UNKNOWN)
  const forged = { ...ref, id: 'never-issued-id' };
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: forged, selectedTasks: tasks, planHash, ledger, nowMs: NOW + 1000 }).code, 'APPROVAL_UNKNOWN');

  // ② 删除 expiresAt 绕过过期校验必须拒 (APPROVAL_MISMATCH)
  const noExpRef = { ...ref, id: 'ref-noexp' };
  delete noExpRef.expiresAt;
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: noExpRef, selectedTasks: tasks, planHash, ledger, nowMs: NOW + 1000 }).code, 'APPROVAL_MISMATCH');

  // ③ 改目标后复用旧 planHash 必须拒 (APPROVAL_MISMATCH)
  const refSwap = mintApprovalRef({ id: 'ref-swap', selectedTasks: tasks, planHash, nowMs: NOW, ttlMs: 60_000, ledger });
  const swappedTasks = [{ ...tasks[0], model: 'm-other-strong' }];
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: refSwap, selectedTasks: swappedTasks, planHash, ledger, nowMs: NOW + 1000 }).code, 'APPROVAL_MISMATCH');

  const expiredRef = mintApprovalRef({ id: 'ref-exp', selectedTasks: tasks, planHash, nowMs: NOW, ttlMs: 1000, ledger });
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: expiredRef, selectedTasks: tasks, planHash, ledger, nowMs: NOW + 2000 }).code, 'APPROVAL_MISMATCH');

  const askCtx = (pick) => ({
    agent: { id: 'lead' },
    userQuestions: {
      ask: async (req) => ({ answers: [{ id: req.questions[0].id, selected: [pick] }] }),
    },
  });

  const qDecision = await requestQuotaExhaustedDecision(askCtx('换另一家有额度的订阅'), { tier: 'work', routeLabel: 'provider-a:model-work' });
  assert.equal(qDecision.ok, true);
  assert.equal(qDecision.action, 'other_subscription');

  const sDecision = await requestTwoStrikeDecision(askCtx({ label: '开救火档（单次授权）' }), {
    strikeReport: { summary: '2 failures' },
    selectedTasks: tasks,
    planHash,
    ledger,
    nowMs: NOW,
  });
  assert.equal(sDecision.ok, true);
  assert.equal(sDecision.action, 'rescue_once');
  assert.equal(sDecision.approvalRef.planHash, planHash);
  assert.equal(ledger.isIssued(sDecision.approvalRef.id), true);

  const noLedgerTwoStrike = await requestTwoStrikeDecision(askCtx({ label: '开救火档（单次授权）' }), {
    strikeReport: { summary: '2 failures' },
    selectedTasks: tasks,
    planHash,
    nowMs: NOW,
  });
  assert.equal(noLedgerTwoStrike.ok, false);
  assert.equal(noLedgerTwoStrike.code, 'APPROVAL_LEDGER_REQUIRED');

  const pCancel = await requestProtectedDispatchApproval(askCtx('取消'), { routeLabel: 'provider-c:m-rescue', reasons: ['tier_protected'] });
  assert.equal(pCancel.ok, false);
  assert.equal(pCancel.code, 'USER_CANCELLED');
  assert.equal(pCancel.activationCount, 0);

  const pApprove = await requestProtectedDispatchApproval(askCtx('单次授权启动'), { routeLabel: 'provider-c:m-rescue', reasons: ['tier_protected'], selectedTasks: tasks, planHash, ledger, nowMs: NOW });
  assert.equal(pApprove.ok, true);
  assert.equal(pApprove.approved, true);
  assert.equal(pApprove.approvalRef.source, APPROVAL_SOURCE);
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: pApprove.approvalRef, selectedTasks: tasks, planHash, nowMs: NOW + 1000 }).code, 'APPROVAL_LEDGER_MISSING');
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: pApprove.approvalRef, selectedTasks: tasks, planHash, ledger, nowMs: NOW + 1000 }).ok, true);

  // Astra R2 反例：id 与 taskId 冲突必须拒绝，防止改 id 保留旧 taskId 冒用 hash
  const conflictTask = [{ ...tasks[0], id: 'tampered-id', taskId: 'rescue-1' }];
  const conflictRef = { ...pApprove.approvalRef, taskIds: ['tampered-id'], taskRevisions: { 'tampered-id': 1 } };
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: conflictRef, selectedTasks: conflictTask, planHash, ledger, nowMs: NOW + 1000 }).code, 'APPROVAL_MISMATCH');

  const noLedgerProtect = await requestProtectedDispatchApproval(askCtx('单次授权启动'), { routeLabel: 'provider-c:m-rescue', reasons: ['tier_protected'], selectedTasks: tasks, planHash, nowMs: NOW });
  assert.equal(noLedgerProtect.ok, false);
  assert.equal(noLedgerProtect.code, 'APPROVAL_LEDGER_REQUIRED');

  const customReject = await requestProtectedDispatchApproval({
    agent: { id: 'lead' },
    userQuestions: { ask: async (req) => ({ answers: [{ id: req.questions[0].id, customText: 'override', selected: ['单次授权启动'] }] }) },
  }, { routeLabel: 'x', selectedTasks: tasks, planHash });
  assert.equal(customReject.ok, false);
  assert.equal(customReject.code, 'INVALID_CONFIRMATION_RESPONSE');

  assert.match(WORKBENCH_CARD_CSS, /\.sws-ap-task/);
  assert.match(WORKBENCH_CARD_CSS, /\.sws-wb-btn-primary/);
});

await test('cards: buildWorkbenchCardView projects multi-row approval card model', () => {
  const snap = routingSnapshot({ modelPool: POOL, expertRoles: 'defaults' });
  const card = DEFAULT_TEAM_CARDS.find((c) => c.id === 'card-parallel-dev');
  const preview = previewTeamCard(card, snap, {
    scopeBindings: { $frontend: 'src/ui', $backend: 'src/api', $integration: 'src/main' },
    previewSlot: (slot) => resolveUnifiedDelegation({ role: slot.role }, snap, {
      nowMs: NOW,
      authorizationView: new Set(['provider-a:model-work', 'provider-b:model-think']),
      policyOnly: true,
    }),
  });
  const view = buildWorkbenchCardView(preview);
  assert.equal(view.title, '前后端并行队');
  assert.equal(view.tasks.length, 4);
  assert.equal(view.taskLines.length, 4);
  assert.equal(view.costSummary.estimatedTotalCostWeight, 7);
  assert.equal(view.planHash, '', 'must not masquerade snapshotRevision as planHash');
  assert.equal(view.planHashShort, '');
  assert.equal(view.snapshotRevision, snap.revision);
  assert.equal(view.status, 'ready', 'authorized conflict-free preview reports ready');
  const unknownPreview = previewTeamCard(card, snap, {
    scopeBindings: { $frontend: 'src/ui', $backend: 'src/api', $integration: 'src/main' },
    previewSlot: (slot) => resolveUnifiedDelegation({ role: slot.role }, snap, { nowMs: NOW, policyOnly: true }),
  });
  assert.equal(buildWorkbenchCardView(unknownPreview).status, 'auth_unknown', 'unknown host auth must not report ready');
  const viewWithHash = buildWorkbenchCardView(preview, { planHash: 'a'.repeat(64) });
  assert.equal(viewWithHash.planHashShort.length, 12);
});

await test('Astra Block regressions: economize inherit bypass, legacy revision drift, no forged default gen, pending reconcile, no Date.now leak', () => {
  // 1) 经济继承：tier=rescue + max + 空授权集合必须拦截
  const econSnap = { modelPool: POOL, expertRoles: DEFAULT_EXPERT_ROLES, effortPolicy: { protectedEfforts: ['max'], protectedTiers: ['rescue'] } };
  const rescueAttempt = resolveUnifiedDelegation({ tier: 'rescue', reasoning_effort: 'max' }, econSnap, {
    mode: 'economize', nowMs: NOW, authorizationView: new Set(),
  });
  assert.equal(rescueAttempt.ok, false, 'economize inherit must not bypass tier=rescue');
  const maxAttempt = resolveUnifiedDelegation({ reasoning_effort: 'max' }, econSnap, {
    mode: 'economize', nowMs: NOW, authorizationView: new Set(),
  });
  assert.equal(maxAttempt.ok, false, 'economize inherit must not bypass max effort / empty auth');
  assert.equal(maxAttempt.error.code, 'host_auth_unknown');

  // 2) 未传 nowMs 不误读系统时钟：旧 hint 在缺 nowMs 时必须 fail-open，不触发 unavailable
  const noClock = resolveUnifiedDelegation({ role: 'planner' }, { modelPool: POOL, expertRoles: DEFAULT_EXPERT_ROLES }, {
    authorizationView: new Set(['provider-b:model-think']),
    availabilitySnapshot: { getAvailability: () => ({ status: 'unavailable', observedAt: Date.now(), validUntil: Date.now() + 60_000 }) },
  });
  assert.equal(noClock.ok, true);
  assert.equal(noClock.availabilityAllUnavailable, undefined);

  // 3) legacy executor/experts 变更必须改变 revision，旧 expectedRevision 报 snapshot_drifted
  const legA = routingSnapshot({ modelPool: 'legacy', modelGroups: 'legacy', executor: { provider: 'p1', model: 'm1', reasoningEffort: 'low' }, experts: [] });
  const legB = routingSnapshot({ modelPool: 'legacy', modelGroups: 'legacy', executor: { provider: 'p2', model: 'm2', reasoningEffort: 'low' }, experts: [] });
  assert.notEqual(legA.revision, legB.revision, 'changing legacy executor must change revision');
  const legDrift = resolveUnifiedDelegation({}, legB, { expectedRevision: legA.revision, policyOnly: true, nowMs: NOW });
  assert.equal(legDrift.ok, false);
  assert.equal(legDrift.error.code, 'snapshot_drifted');

  // Astra R3 反例：删除 legacy executor.reasoningEffort 或切换 protected 必须改变 revision，绝不复用原摘要
  const legMax = routingSnapshot({ modelPool: 'legacy', modelGroups: 'legacy', executor: { provider: 'p1', model: 'm1' }, experts: [] });
  const legDeletedEffort = { ...legMax, executor: { provider: 'p1', model: 'm1' } };
  const legTamperedCheck = resolveUnifiedDelegation(
    { provider: 'p1', model: 'm1', reasoning_effort: 'low' },
    legDeletedEffort,
    { authorizationView: new Set(['p1:m1']), nowMs: NOW },
  );
  assert.equal(legTamperedCheck.ok, false, 'deleting executor.reasoningEffort must not silently reuse max revision');
  assert.equal(legTamperedCheck.error.code, 'snapshot_invalid');
  const revWithProtected = computeRoutingRevision({ modelPool: 'legacy', modelGroups: 'legacy', executor: { provider: 'p1', model: 'm1', reasoningEffort: 'low', protected: true }, experts: [] });
  assert.notEqual(legA.revision, revWithProtected, 'toggling legacy executor.protected must change revision');

  // 4) quota-board 缺失 accountGeneration 不得伪造 'default'，且尊重 expectedAccountGenerations
  const noGen = parseQuotaBoardSnapshot({
    schemaVersion: 1,
    providers: [{ provider: 'provider-a', status: 'unavailable', observedAt: new Date(NOW - 1000).toISOString(), stale: false, windows: { fiveHour: { remainingFraction: 0 } } }],
  }, { nowMs: NOW, routes: [{ provider: 'provider-a', model: 'm1' }] });
  const noGenProfile = noGen.profiles.get('provider-a:m1');
  assert.equal(noGenProfile.quotaTrusted, false, 'missing accountGeneration must not be forged as default');
  assert.equal(noGenProfile.accountGeneration, undefined);

  const perProvGen = parseQuotaBoardSnapshot({
    schemaVersion: 1,
    providers: [{ provider: 'provider-a', status: 'available', observedAt: new Date(NOW - 1000).toISOString(), stale: false, accountGeneration: 'acct-old' }],
  }, { nowMs: NOW, routes: [{ provider: 'provider-a', model: 'm1' }], expectedAccountGenerations: { 'provider-a': 'acct-new' } });
  assert.equal(perProvGen.profiles.get('provider-a:m1').quotaTrusted, false, 'expectedAccountGenerations mismatch must untrust');
  assert.equal(perProvGen.profiles.get('provider-a:m1').reason, 'account_generation_mismatch');

  // 5) strike-tracker 待对账记录收到同 attemptId 真实终态必须对账入账（不得丢弃）
  const tracker = createStrikeTracker();
  const p = tracker.record({ taskKey: 'rec-1', attemptId: 'att-x', outcome: 'timeout' });
  assert.equal(p.strikeCount, 0);
  assert.equal(p.pendingReconciliationCount, 1);
  const reconciled = tracker.record({ taskKey: 'rec-1', attemptId: 'att-x', outcome: 'confirmed_failed', provider: 'provider-a', model: 'm1', errorSignature: 'E1' });
  assert.equal(reconciled.reconciled, true);
  assert.equal(reconciled.duplicate, false);
  assert.equal(reconciled.strikeCount, 1);
  assert.equal(reconciled.pendingReconciliationCount, 0);

  // Astra R2 反例：completed 后必须保留 finalizedAttempts 去重及其他 pendingAttempts
  tracker.record({ taskKey: 'rec-1', attemptId: 'att-other-pending', outcome: 'timeout' });
  const doneRec = tracker.record({ taskKey: 'rec-1', attemptId: 'att-ok', outcome: 'completed' });
  assert.equal(doneRec.reset, true);
  assert.equal(doneRec.strikeCount, 0);
  assert.equal(doneRec.pendingReconciliationCount, 1, 'other pending attempt must survive completed reset');
  const replayFail = tracker.record({ taskKey: 'rec-1', attemptId: 'att-x', outcome: 'confirmed_failed', errorSignature: 'E1' });
  assert.equal(replayFail.duplicate, true, 'old failed attemptId must not re-count after completed');
  assert.equal(replayFail.strikeCount, 0);
});

await test('Astra R2 regressions: economize inherit checks matchingRows/tier/effort/quota & quota-board never trusts caller route gen', () => {
  const rescuePool = {
    defaultTier: 'work',
    paidBeforeFallback: false,
    rows: [
      { provider: 'provider-c', model: 'm-rescue', tier: 'rescue', defaultEffort: 'max', preferred: false, protected: true, costWeight: 8 },
    ],
  };
  const snap = { modelPool: rescuePool, expertRoles: DEFAULT_EXPERT_ROLES, effortPolicy: { protectedEfforts: ['max'], protectedTiers: ['rescue'] } };
  const inheritProtected = resolveUnifiedDelegation({}, snap, {
    mode: 'economize',
    route: { provider: 'provider-c', model: 'm-rescue' },
    authorizationView: new Set(['provider-c:m-rescue']),
    nowMs: NOW,
  });
  assert.equal(inheritProtected.ok, false);
  assert.equal(inheritProtected.error.code, 'protected');
  assert.equal(inheritProtected.effectiveProtected, true);
  assert.equal(inheritProtected.axes.tierProtected, true);
  assert.equal(inheritProtected.axes.modelRowProtected, true);
  assert.equal(inheritProtected.axes.effortProtected, true);

  const exhaustedMap = new Map([
    ['provider-c:m-rescue', { quotaTrusted: true, fresh: true, quotaStatus: 'unavailable', remainingFraction: 0 }],
  ]);
  const inheritExhausted = resolveUnifiedDelegation({}, snap, {
    mode: 'economize',
    route: { provider: 'provider-c', model: 'm-rescue' },
    authorizationView: new Set(['provider-c:m-rescue']),
    profileMap: exhaustedMap,
    nowMs: NOW,
  });
  assert.equal(inheritExhausted.ok, false);
  assert.equal(inheritExhausted.error.code, 'quota_unavailable');

  // quota-board 不得采信调用方 route.accountGeneration，且 provider 级新鲜 unavailable 不被未新鲜确认模型覆盖
  const spoofRouteGen = parseQuotaBoardSnapshot({
    schemaVersion: 1,
    providers: [{ provider: 'provider-a', status: 'unavailable', observedAt: new Date(NOW - 1000).toISOString(), stale: false, windows: { fiveHour: { remainingFraction: 0 } } }],
  }, { nowMs: NOW, routes: [{ provider: 'provider-a', model: 'm1', accountGeneration: 'caller-spoof' }] });
  assert.equal(spoofRouteGen.profiles.get('provider-a:m1').quotaTrusted, false);
  assert.equal(spoofRouteGen.profiles.get('provider-a:m1').accountGeneration, undefined);

  const provExhausted = parseQuotaBoardSnapshot({
    schemaVersion: 1,
    providers: [{ provider: 'provider-a', status: 'unavailable', observedAt: new Date(NOW - 1000).toISOString(), stale: false, accountGeneration: 'acct-1', windows: { fiveHour: { remainingFraction: 0 } } }],
    models: { 'provider-a:m1': { status: 'available', observedAt: new Date(NOW - 1000).toISOString(), stale: false, accountGeneration: 'acct-1', remainingFraction: 0.9 } },
  }, { nowMs: NOW, routes: [{ provider: 'provider-a', model: 'm1' }] });
  assert.equal(provExhausted.profiles.get('provider-a:m1').quotaStatus, 'unavailable');
  assert.equal(provExhausted.profiles.get('provider-a:m1').quotaTrusted, true);

  // Astra R3 补充回归：① configuredRouteKeys 对损坏非 null modelPool 不复活旧组
  for (const bad of [[], {}, 'garbage', { defaultTier: 'work', rows: [{ provider: 'p', model: 'm', tier: 'invalid' }] }]) {
    assert.equal(configuredRouteKeys({ modelPool: bad, executor: { provider: 'old', model: 'exec' } }).size, 0);
  }

  // ② approval ledger getIssued 不可篡改 + nowMs:NaN 拒绝 + consume-only 账本拒绝
  const immLedger = createApprovalLedger();
  const immTasks = [{ id: 't1', taskId: 't1', revision: 1, provider: 'p', model: 'm', role: 'rescue', writeScopes: [] }];
  const immHash = computePlanHash(immTasks);
  const immRef = mintApprovalRef({ id: 'imm-1', selectedTasks: immTasks, planHash: immHash, nowMs: NOW, ttlMs: 1000, ledger: immLedger });
  assert.throws(() => { immLedger.getIssued('imm-1').expiresAt = new Date(NOW + 999_999).toISOString(); });
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: immRef, selectedTasks: immTasks, planHash: immHash, ledger: immLedger, nowMs: Number.NaN }).code, 'APPROVAL_MISMATCH');
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: immRef, selectedTasks: immTasks, planHash: immHash, ledger: { consume: () => true }, nowMs: NOW + 100 }).code, 'APPROVAL_LEDGER_INVALID');
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: { ...immRef, id: 'bypass-attempt' }, selectedTasks: immTasks, planHash: immHash, ledger: immLedger, nowMs: NOW + 100, requireIssued: false }).code, 'APPROVAL_UNKNOWN');

  // ③ quota-board refreshFailed / network error + remainingFraction:0 / 显式过期 validUntil 不得误熔断
  const failSnap = parseQuotaBoardSnapshot({
    schemaVersion: 1,
    providers: [
      { provider: 'p-rf', status: 'unavailable', refreshFailed: true, observedAt: new Date(NOW - 1000).toISOString(), accountGeneration: 'g1', windows: { fiveHour: { remainingFraction: 0 } } },
      { provider: 'p-net', status: 'unknown', errorCode: 'network', observedAt: new Date(NOW - 1000).toISOString(), accountGeneration: 'g1', windows: { fiveHour: { remainingFraction: 0 } } },
      { provider: 'p-exp', status: 'unavailable', observedAt: new Date(NOW - 1000).toISOString(), validUntil: new Date(NOW - 100).toISOString(), accountGeneration: 'g1', windows: { fiveHour: { remainingFraction: 0 } } },
    ],
  }, {
    nowMs: NOW,
    routes: [
      { provider: 'p-rf', model: 'm' },
      { provider: 'p-net', model: 'm' },
      { provider: 'p-exp', model: 'm' },
    ],
  });
  for (const key of ['p-rf:m', 'p-net:m', 'p-exp:m']) {
    assert.equal(failSnap.profiles.get(key).quotaTrusted, false, `${key} must not circuit-break`);
  }

  // ③b provider 新鲜 unavailable 代次 new + 模型新鲜 unavailable 代次 old + expected=new → 必须命中 provider 可信硬拒；顶层 raw.accountGeneration 不得借用
  const genPickSnap = parseQuotaBoardSnapshot({
    schemaVersion: 1,
    accountGeneration: 'top-level-spoof',
    providers: [
      { provider: 'p-match', status: 'unavailable', observedAt: new Date(NOW - 1000).toISOString(), accountGeneration: 'new', windows: { fiveHour: { remainingFraction: 0 } } },
      { provider: 'p-nogen', status: 'unavailable', observedAt: new Date(NOW - 1000).toISOString(), windows: { fiveHour: { remainingFraction: 0 } } },
    ],
    models: {
      'p-match:m': { status: 'unavailable', observedAt: new Date(NOW - 1000).toISOString(), accountGeneration: 'old', remainingFraction: 0 },
    },
  }, {
    nowMs: NOW,
    routes: [
      { provider: 'p-match', model: 'm' },
      { provider: 'p-nogen', model: 'm' },
    ],
    expectedAccountGenerations: { 'p-match': 'new' },
  });
  assert.equal(genPickSnap.profiles.get('p-match:m').quotaTrusted, true);
  assert.equal(genPickSnap.profiles.get('p-match:m').quotaStatus, 'unavailable');
  assert.equal(genPickSnap.profiles.get('p-match:m').accountGeneration, 'new');
  assert.equal(genPickSnap.profiles.get('p-nogen:m').quotaTrusted, false);
  assert.equal(genPickSnap.profiles.get('p-nogen:m').accountGeneration, undefined);

  // ④ strike-tracker 延迟乱序对账按发起顺序重算连续错误签名（X, Y, X 不得因延迟变为 Y, X, X 提前升级）
  const seqTracker = createStrikeTracker({ maxStrikes: 4 });
  seqTracker.record({ taskKey: 'ord-1', attemptId: 's1', outcome: 'timeout' });
  seqTracker.record({ taskKey: 'ord-1', attemptId: 's2', outcome: 'confirmed_failed', errorSignature: 'Y' });
  seqTracker.record({ taskKey: 'ord-1', attemptId: 's3', outcome: 'confirmed_failed', errorSignature: 'X' });
  const late = seqTracker.record({ taskKey: 'ord-1', attemptId: 's1', outcome: 'confirmed_failed', errorSignature: 'X' });
  assert.equal(late.escalated, false, 'attempt sequence X,Y,X must not escalate on repeated signature');

  // ⑤ strike-tracker lastCompletedSeq：旧成功不得抹掉更晚的两次失败；旧失败不得计入新一轮
  const c1 = createStrikeTracker();
  c1.record({ taskKey: 'seq-1', attemptId: 'a', outcome: 'timeout' });
  c1.record({ taskKey: 'seq-1', attemptId: 'b', outcome: 'confirmed_failed' });
  c1.record({ taskKey: 'seq-1', attemptId: 'c', outcome: 'confirmed_failed' });
  const lateWin = c1.record({ taskKey: 'seq-1', attemptId: 'a', outcome: 'completed' });
  assert.equal(lateWin.strikeCount, 2, 'older completion must not erase two newer failures');
  assert.equal(lateWin.escalated, true);

  const c2 = createStrikeTracker();
  c2.record({ taskKey: 'seq-2', attemptId: 'a', outcome: 'timeout' });
  c2.record({ taskKey: 'seq-2', attemptId: 'b', outcome: 'completed' });
  c2.record({ taskKey: 'seq-2', attemptId: 'c', outcome: 'confirmed_failed' });
  const lateOldFail = c2.record({ taskKey: 'seq-2', attemptId: 'a', outcome: 'confirmed_failed' });
  assert.equal(lateOldFail.strikeCount, 1, 'older failure before newer completion must not count');
  assert.equal(lateOldFail.escalated, false);

  // ⑥ verifyAndConsumeApprovalRef 缺 selectedTasks 必须返回 APPROVAL_MISMATCH 而非抛 TypeError
  assert.equal(verifyAndConsumeApprovalRef({ approvalRef: immRef, planHash: immHash, ledger: immLedger, nowMs: NOW + 100 }).code, 'APPROVAL_MISMATCH');

  // ⑦ 缺 revision 的任务禁止签发审批凭证
  const noRevTasks = [{ id: 'no-rev', provider: 'p', model: 'm' }];
  const noRevHash = computePlanHash(noRevTasks);
  assert.throws(() => mintApprovalRef({ id: 'nr-1', selectedTasks: noRevTasks, planHash: noRevHash, nowMs: NOW, ledger: immLedger }), /revision/);

  // ⑧ quota-board 显式坏时间戳 validUntil:'oops' / model.observedAt:'oops' 不得回退成新鲜记录
  const badTsSnap = parseQuotaBoardSnapshot({
    schemaVersion: 1,
    observedAt: new Date(NOW - 1000).toISOString(),
    providers: [
      { provider: 'p-badv', status: 'unavailable', observedAt: new Date(NOW - 1000).toISOString(), validUntil: 'oops', accountGeneration: 'new', windows: { fiveHour: { remainingFraction: 0 } } },
    ],
    models: {
      'p-badm:m': { status: 'unavailable', observedAt: 'oops', accountGeneration: 'new', remainingFraction: 0 },
    },
  }, {
    nowMs: NOW,
    routes: [{ provider: 'p-badv', model: 'm' }, { provider: 'p-badm', model: 'm' }],
    expectedAccountGenerations: { 'p-badv': 'new', 'p-badm': 'new' },
  });
  assert.equal(badTsSnap.profiles.get('p-badv:m').quotaTrusted, false);
  assert.equal(badTsSnap.profiles.get('p-badm:m').quotaTrusted, false);
});

const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2));
if (failed.length > 0) process.exit(1);
