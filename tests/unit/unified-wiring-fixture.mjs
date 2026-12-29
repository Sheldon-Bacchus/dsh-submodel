#!/usr/bin/env node
/**
 * unified-wiring-fixture.mjs —— 统一 5 档模型池「后端运行时接线」离线集成夹具。
 *
 * 覆盖：delegation 统一派发 / fail-closed / 四轴保护 / 审批引用一次性消费 / 配额档案降级 /
 * strike 记账 / watchdog 池模式改派候选 / legacy 兼容。零网络、零真实 LLM。
 *
 * 运行：node tests/unit/unified-wiring-fixture.mjs
 * 输出：JSON { total, failed, results }；失败时退出码 1。
 */
import assert from 'node:assert/strict';
import {
  Config,
  DEFAULT_EXPERT_ROLES,
  readEffortPolicy,
  readModelPool,
  validateExpertRole,
} from '../../lib/config.js';
import {
  MODEL_TIERS,
  validateModelPool,
} from '../../lib/policy.js';
import { createDelegateTool } from '../../lib/delegation.js';
import { installWatchdog, poolAutoRetryCandidates } from '../../lib/watchdog.js';
import {
  computePlanHash,
  createApprovalLedger,
  mintApprovalRef,
} from '../../lib/approval.js';
import { createStrikeTracker } from '../../lib/strike-tracker.js';

const NOW = Date.UTC(2026, 11, 29, 3, 0, 0);
const EFFORT_POLICY = readEffortPolicy({});
assert.equal(EFFORT_POLICY !== null, true, 'default effort policy must load');

// ───────────────────────── 夹具基础设施 ─────────────────────────

const results = [];
async function test(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail === undefined ? '' : String(detail) });
  } catch (error) {
    results.push({ name, ok: false, detail: `${error?.name ?? 'Error'}: ${error?.message ?? error}` });
  }
}

function makeNativeDefinition() {
  return {
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string' },
        prompt: { type: 'string' },
        provider: { type: 'string' },
        model: { type: 'string' },
        reasoning_effort: { type: 'string' },
        run_in_background: { type: 'boolean' },
      },
      required: ['description', 'prompt'],
    },
    output: { schema: { type: 'object' }, render: () => [] },
  };
}

function makeAgent(callerRoute = { provider: 'main-p', model: 'main-m' }) {
  return {
    id: 'root-agent',
    options: {},
    session: {
      header: { delegationDepth: 0 },
      requestHeader: () => ({ config: callerRoute }),
    },
  };
}

function authSetFor(pool) {
  return new Set(pool.rows.map((row) => `${row.provider}:${row.model}`));
}

const DEFAULT_RECEIPT_STUB = () => {
  const receipts = [];
  return {
    receipts,
    execute: async (input) => {
      const forwarded = JSON.parse(input.calls[0].arguments);
      const value = {
        kind: 'activation',
        name: forwarded.name,
        agentId: 'child-1',
        provider: forwarded.provider,
        model: forwarded.model,
        marker: 'native-receipt',
      };
      receipts.push(value);
      return { results: [{ callId: input.calls[0].id, result: { isError: false, value } }], additionalContexts: [], concluded: false };
    },
  };
};

/**
 * 构造一个 delegate_task 调用世界。execute 可替换为返回 isError / 空 results / 抛错。
 */
function makeWorld({ modelPool, toolOptions = {}, agent = makeAgent(), execute, toolCtx } = {}) {
  const calls = [];
  const logs = [];
  const receiptsStub = DEFAULT_RECEIPT_STUB();
  const execImpl = execute ?? receiptsStub.execute;
  const ctx = toolCtx ?? {
    get: (name) => name === 'sessionProjections'
      ? { getProjections: () => ({ values: { subagentCatalog: [] } }) }
      : undefined,
    tools: {
      execute: async (input) => {
        calls.push(input);
        return execImpl(input);
      },
    },
  };
  const tool = createDelegateTool({
    ctx,
    nativeDefinition: makeNativeDefinition(),
    executor: undefined,
    experts: [],
    modelGroups: undefined,
    economyRoutes: [],
    expertRoles: DEFAULT_EXPERT_ROLES,
    effortPolicy: EFFORT_POLICY,
    logger: {
      info: (...parts) => logs.push(parts.join(' ')),
      warn: (...parts) => logs.push(parts.join(' ')),
    },
    modelPool,
    ...toolOptions,
  });
  let seq = 0;
  const exec = (callId) => ({
    callId: callId ?? `C${++seq}`,
    signal: new AbortController().signal,
    agent,
    deferContext: () => {},
    concludeTurn: () => {},
  });
  return { tool, ctx, calls, logs, receipts: receiptsStub.receipts, exec, agent };
}

async function expectThrow(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to reject, but it resolved');
}

function attributionOf(logs) {
  const line = logs.find((entry) => entry.includes('delegate_task attribution'));
  assert.ok(line, `attribution log missing; logs=${JSON.stringify(logs)}`);
  return JSON.parse(line.slice(line.indexOf('{')));
}

// ───────────────────────── 模型池夹具 ─────────────────────────

const FULL_POOL = {
  defaultTier: 'work',
  paidBeforeFallback: false,
  rows: [
    { provider: 'p-fast', model: 'm-fast', tier: 'fast', defaultEffort: 'low', protected: false },
    { provider: 'p-work', model: 'm-work-a', tier: 'work', defaultEffort: 'medium', protected: false },
    { provider: 'p-work', model: 'm-work-b', tier: 'work', defaultEffort: 'high', protected: false },
    { provider: 'p-work', model: 'm-guard', tier: 'work', defaultEffort: 'low', protected: true },
    { provider: 'p-check', model: 'm-check', tier: 'check', defaultEffort: 'high', protected: false },
    { provider: 'p-think', model: 'm-think', tier: 'think', defaultEffort: 'high', protected: false },
    { provider: 'p-think', model: 'm-think-2', tier: 'think', defaultEffort: 'medium', protected: false },
    { provider: 'p-rescue', model: 'm-rescue', tier: 'rescue', defaultEffort: 'xhigh', protected: false },
  ],
};
assert.notEqual(validateModelPool(FULL_POOL), 'legacy', 'fixture pool must validate');
assert.equal(readModelPool({ modelPool: FULL_POOL }).rows.length, FULL_POOL.rows.length);

const SPARSE_POOL = {
  defaultTier: 'work',
  paidBeforeFallback: false,
  rows: [
    { provider: 'p-work', model: 'm-work-a', tier: 'work', defaultEffort: 'medium', protected: false },
    { provider: 'p-think', model: 'm-think', tier: 'think', defaultEffort: 'high', protected: false },
  ],
};

// ───────────────────────── 1. 正常派发 + 归因 + 控制字段剥离 ─────────────────────────

await test('统一池激活：fast/work/check/think 解析正确、控制参数剥离、回执未篡改、归因诚实', async () => {
  const cases = [
    { label: 'fast', args: { tier: 'fast', prompt: 'TASK' }, tier: 'fast', provider: 'p-fast', model: 'm-fast', effort: 'low' },
    { label: 'work', args: { role: 'implementer', prompt: 'TASK' }, tier: 'work', provider: 'p-work', model: 'm-work-a', effort: 'high' },
    { label: 'check', args: { role: 'integrator', prompt: 'TASK' }, tier: 'check', provider: 'p-check', model: 'm-check', effort: 'high' },
    { label: 'think', args: { role: 'planner', prompt: 'TASK' }, tier: 'think', provider: 'p-think', model: 'm-think', effort: 'high' },
  ];
  for (const item of cases) {
    const world = makeWorld({ modelPool: FULL_POOL, toolOptions: { authorizationView: authSetFor(FULL_POOL) } });
    const receipt = await world.tool.execute(item.args, world.exec(`C-${item.label}`));
    assert.equal(world.calls.length, 1, `${item.label}: must dispatch exactly once`);
    const forwarded = JSON.parse(world.calls[0].calls[0].arguments);
    assert.equal(forwarded.provider, item.provider, `${item.label} provider`);
    assert.equal(forwarded.model, item.model, `${item.label} model`);
    assert.equal(forwarded.reasoning_effort, item.effort, `${item.label} applied effort`);
    for (const control of ['role', 'allow_protected', 'tier', 'approvalRef', 'approvalTasks', 'taskKey', 'taskId']) {
      assert.equal(Object.hasOwn(forwarded, control), false, `${item.label}: control field ${control} leaked to native subagent`);
    }
    assert.equal(receipt, world.receipts[0], `${item.label}: native receipt identity must be preserved`);
    assert.equal(receipt.marker, 'native-receipt');
    const log = attributionOf(world.logs);
    assert.equal(log.routeSource, 'group', `${item.label} routeSource`);
    assert.equal(log.selectionSource, 'tier', `${item.label} selectionSource`);
    assert.equal(log.poolSource, 'pool', `${item.label} poolSource`);
    assert.equal(log.protectedBypassed, false, `${item.label} unprotected dispatch must not claim bypass`);
    assert.equal(log.requestedEffort, item.effort, `${item.label} requestedEffort`);
    assert.equal(log.appliedEffort, item.effort, `${item.label} appliedEffort`);
    assert.equal(log.observedModel, `${item.provider}:${item.model}`, `${item.label} observedModel`);
    assert.equal(log.modelApplied, `${item.provider}:${item.model}`, `${item.label} modelApplied`);
    assert.equal(log.requestedTier, item.tier, `${item.label} requestedTier`);
  }
});

await test('统一池显式 pair：selectionSource/routeSource=explicit，行默认 effort 生效', async () => {
  const world = makeWorld({ modelPool: FULL_POOL, toolOptions: { authorizationView: authSetFor(FULL_POOL) } });
  await world.tool.execute({ provider: 'p-work', model: 'm-work-a', prompt: 'TASK' }, world.exec('C-explicit'));
  const forwarded = JSON.parse(world.calls[0].calls[0].arguments);
  assert.equal(forwarded.provider, 'p-work');
  assert.equal(forwarded.model, 'm-work-a');
  assert.equal(forwarded.reasoning_effort, 'medium');
  const log = attributionOf(world.logs);
  assert.equal(log.selectionSource, 'explicit');
  assert.equal(log.routeSource, 'explicit');
});

// ───────────────────────── 2. 缺档 ─────────────────────────

await test('缺档：未配置 fast / rescue 返回 tier_unconfigured 且 activationCount: 0、零激活', async () => {
  for (const args of [{ tier: 'fast', prompt: 'TASK' }, { role: 'rescue', prompt: 'TASK' }]) {
    const world = makeWorld({ modelPool: SPARSE_POOL, toolOptions: { authorizationView: authSetFor(SPARSE_POOL) } });
    const error = await expectThrow(world.tool.execute(args, world.exec('C-missing')));
    assert.equal(error.code, 'tier_unconfigured', `expected tier_unconfigured for ${JSON.stringify(args)}`);
    assert.equal(error.activationCount, 0);
    assert.equal(world.calls.length, 0, 'no activation on unconfigured tier');
  }
});

// ───────────────────────── 3. 四轴保护 ─────────────────────────

await test('四轴保护：rescue 档 / 受保护行 / 受保护角色 / 受保护 effort 拒绝，严格 true 才放行', async () => {
  const protectedCases = [
    { label: 'rescue tier', args: { tier: 'rescue', prompt: 'TASK' } },
    { label: 'protected row', args: { provider: 'p-work', model: 'm-guard', prompt: 'TASK' } },
    { label: 'rescue role', args: { role: 'rescue', prompt: 'TASK' } },
    { label: 'protected effort', args: { tier: 'work', reasoning_effort: 'max', prompt: 'TASK' } },
  ];
  for (const item of protectedCases) {
    const refusedWorld = makeWorld({ modelPool: FULL_POOL, toolOptions: { authorizationView: authSetFor(FULL_POOL) } });
    const error = await expectThrow(refusedWorld.tool.execute(item.args, refusedWorld.exec('C-prot')));
    assert.equal(error.code, 'protected', `${item.label}: must be refused as protected`);
    assert.equal(error.activationCount, 0, `${item.label}: zero activation`);
    assert.ok(Array.isArray(error.reasons) && error.reasons.length > 0, `${item.label}: reasons must list the axis`);
    assert.equal(refusedWorld.calls.length, 0, `${item.label}: must not call the host`);

    const stringWorld = makeWorld({ modelPool: FULL_POOL, toolOptions: { authorizationView: authSetFor(FULL_POOL) } });
    const stringError = await expectThrow(stringWorld.tool.execute({ ...item.args, allow_protected: 'true' }, stringWorld.exec('C-str')));
    assert.equal(stringError.activationCount, 0, `${item.label}: string "true" must keep zero activation`);
    assert.equal(stringWorld.calls.length, 0, `${item.label}: string "true" must not dispatch`);

    const allowedWorld = makeWorld({ modelPool: FULL_POOL, toolOptions: { authorizationView: authSetFor(FULL_POOL) } });
    const receipt = await allowedWorld.tool.execute({ ...item.args, allow_protected: true }, allowedWorld.exec('C-allow'));
    assert.equal(allowedWorld.calls.length, 1, `${item.label}: strict true must dispatch`);
    assert.equal(receipt.marker, 'native-receipt');
    const log = attributionOf(allowedWorld.logs);
    assert.equal(log.protectedBypassed, true, `${item.label}: released dispatch must be attributed honestly`);
  }
});

// ───────────────────────── 4. modelPool === null fail-closed ─────────────────────────

await test('modelPool === null：fail-closed model_pool_invalid 且 activationCount: 0、零激活', async () => {
  const world = makeWorld({ modelPool: null });
  const error = await expectThrow(world.tool.execute({ prompt: 'TASK' }, world.exec('C-null')));
  assert.equal(error.code, 'model_pool_invalid');
  assert.equal(error.activationCount, 0);
  assert.equal(world.calls.length, 0);
});

// ───────────────────────── 5. revision 漂移 ─────────────────────────

await test('revision 漂移：snapshot_drifted 且 activationCount: 0；一致的 revision 正常派发', async () => {
  const driftWorld = makeWorld({
    modelPool: FULL_POOL,
    toolOptions: { authorizationView: authSetFor(FULL_POOL), revision: 'rev-A', currentRevision: () => 'rev-B' },
  });
  const error = await expectThrow(driftWorld.tool.execute({ tier: 'fast', prompt: 'TASK' }, driftWorld.exec('C-drift')));
  assert.equal(error.code, 'snapshot_drifted');
  assert.equal(error.activationCount, 0);
  assert.equal(driftWorld.calls.length, 0);

  const okWorld = makeWorld({
    modelPool: FULL_POOL,
    toolOptions: { authorizationView: authSetFor(FULL_POOL), revision: 'rev-A', currentRevision: () => 'rev-A' },
  });
  await okWorld.tool.execute({ tier: 'fast', prompt: 'TASK' }, okWorld.exec('C-same'));
  assert.equal(okWorld.calls.length, 1);
});

// ───────────────────────── 6. quota-board 降级与硬拒 ─────────────────────────

const QUOTA_POOL = {
  defaultTier: 'work',
  paidBeforeFallback: false,
  rows: [{ provider: 'p-q', model: 'm-q-a', tier: 'work', defaultEffort: 'medium', protected: false }],
};

await test('quota-board：新鲜同账号 unavailable 硬拒；健康/缺失/损坏/过期档案不被误杀', async () => {
  const quotaOptions = (readQuotaSnapshot, extra = {}) => ({
    modelPool: QUOTA_POOL,
    toolOptions: { authorizationView: authSetFor(QUOTA_POOL), readQuotaSnapshot, ...extra },
  });

  // 新鲜不可用 → 硬拒
  const unavailableWorld = makeWorld(quotaOptions(() => ({
    ok: true, status: 'ready', apiKey: 'TOP-SECRET-KEY',
    profiles: new Map([['p-q:m-q-a', { quotaTrusted: true, fresh: true, quotaStatus: 'unavailable', account: 'acct-1' }]]),
  })));
  const rejected = await expectThrow(unavailableWorld.tool.execute({ role: 'implementer', prompt: 'TASK' }, unavailableWorld.exec('C-quota-bad')));
  assert.equal(rejected.code, 'quota_unavailable');
  assert.equal(rejected.activationCount, 0);
  assert.equal(unavailableWorld.calls.length, 0);
  assert.equal(JSON.stringify(unavailableWorld.logs).includes('TOP-SECRET-KEY'), false, 'secret fields must never leak into logs');
  assert.equal(JSON.stringify(unavailableWorld.calls).includes('TOP-SECRET-KEY'), false, 'secret fields must never leak into forwarded args');

  // 健康 → 放行
  const healthyWorld = makeWorld(quotaOptions(() => ({
    ok: true, status: 'ready',
    profiles: new Map([['p-q:m-q-a', { quotaTrusted: true, fresh: true, quotaStatus: 'available' }]]),
  })));
  await healthyWorld.tool.execute({ role: 'implementer', prompt: 'TASK' }, healthyWorld.exec('C-quota-ok'));
  assert.equal(healthyWorld.calls.length, 1);

  // 读取抛错 / 损坏 / 缺失 → 降级 undefined，不误杀
  const degradeCases = [
    { label: 'reader throws', options: quotaOptions(() => { throw new Error('quota-board unreadable'); }) },
    { label: 'corrupt profiles', options: quotaOptions(() => ({ ok: true, profiles: 'corrupt' })) },
    { label: 'missing snapshot', options: quotaOptions(() => undefined) },
    { label: 'malformed snapshot', options: quotaOptions(() => null) },
    {
      label: 'stale board snapshot',
      options: quotaOptions(undefined, {
        quotaBoardSnapshot: {
          ok: true,
          profiles: new Map([['p-q:m-q-a', { quotaTrusted: true, fresh: false, quotaStatus: 'unavailable' }]]),
        },
      }),
    },
    {
      label: 'damaged board snapshot',
      options: quotaOptions(undefined, { quotaBoardSnapshot: { ok: false, profiles: undefined } }),
    },
  ];
  for (const item of degradeCases) {
    const world = makeWorld(item.options);
    await world.tool.execute({ role: 'implementer', prompt: 'TASK' }, world.exec(`C-quota-${item.label.replace(/\s+/g, '-')}`));
    assert.equal(world.calls.length, 1, `${item.label}: degradation must not kill the dispatch`);
  }
});

// ───────────────────────── 7. approvalRef 一次性消费 ─────────────────────────

await test('approvalRef：受保护派发校验并一次性消费；重放/过期/未知 ledger 一律拒绝且零激活', async () => {
  const guardTarget = { provider: 'p-work', model: 'm-guard' };
  const makeTasks = (provider, model, effort) => [{
    taskId: 'task-1', revision: 1, provider, model, role: null, reasoningEffort: effort, writeScopes: [],
  }];

  const ledger = createApprovalLedger();
  const tasks = makeTasks(guardTarget.provider, guardTarget.model, 'low');
  const ref = mintApprovalRef({ id: 'appr-1', selectedTasks: tasks, planHash: computePlanHash(tasks), nowMs: NOW, ttlMs: 60_000, ledger });
  const world = makeWorld({
    modelPool: FULL_POOL,
    toolOptions: { authorizationView: authSetFor(FULL_POOL), approvalLedger: ledger, nowMs: NOW + 1000 },
  });
  const args = { ...guardTarget, prompt: 'TASK', approvalRef: ref, approvalTasks: tasks };
  const receipt = await world.tool.execute(args, world.exec('C-appr'));
  assert.equal(receipt.marker, 'native-receipt');
  assert.equal(world.calls.length, 1);
  assert.equal(ledger.has('appr-1'), true, 'approvalRef must be consumed');
  const forwarded = JSON.parse(world.calls[0].calls[0].arguments);
  assert.equal(Object.hasOwn(forwarded, 'approvalRef'), false, 'approvalRef must not leak to native subagent');
  assert.equal(Object.hasOwn(forwarded, 'approvalTasks'), false, 'approvalTasks must not leak to native subagent');
  const log = attributionOf(world.logs);
  assert.equal(log.protectedBypassed, true);

  // 重放
  const replay = await expectThrow(world.tool.execute(args, world.exec('C-appr-replay')));
  assert.equal(replay.code, 'APPROVAL_REPLAY');
  assert.equal(replay.activationCount, 0);
  assert.equal(world.calls.length, 1, 'replay must not activate');

  // 过期
  const ledger2 = createApprovalLedger();
  const expired = mintApprovalRef({ id: 'appr-exp', selectedTasks: tasks, planHash: computePlanHash(tasks), nowMs: NOW, ttlMs: 1000, ledger: ledger2 });
  const expiredWorld = makeWorld({
    modelPool: FULL_POOL,
    toolOptions: { authorizationView: authSetFor(FULL_POOL), approvalLedger: ledger2, nowMs: NOW + 5000 },
  });
  const expiredError = await expectThrow(expiredWorld.tool.execute(
    { ...guardTarget, prompt: 'TASK', approvalRef: expired, approvalTasks: tasks },
    expiredWorld.exec('C-appr-expired'),
  ));
  assert.equal(expiredError.code, 'APPROVAL_MISMATCH');
  assert.equal(expiredError.activationCount, 0);
  assert.equal(expiredWorld.calls.length, 0);

  // 未知 ledger 的 ref
  const otherLedger = createApprovalLedger();
  const foreign = mintApprovalRef({ id: 'appr-foreign', selectedTasks: tasks, planHash: computePlanHash(tasks), nowMs: NOW, ttlMs: 60_000, ledger: otherLedger });
  const foreignWorld = makeWorld({
    modelPool: FULL_POOL,
    toolOptions: { authorizationView: authSetFor(FULL_POOL), approvalLedger: createApprovalLedger(), nowMs: NOW + 1000 },
  });
  const foreignError = await expectThrow(foreignWorld.tool.execute(
    { ...guardTarget, prompt: 'TASK', approvalRef: foreign, approvalTasks: tasks },
    foreignWorld.exec('C-appr-foreign'),
  ));
  assert.equal(foreignError.code, 'APPROVAL_UNKNOWN');
  assert.equal(foreignError.activationCount, 0);
  assert.equal(foreignWorld.calls.length, 0);

  // 携带 approvalRef 但没有可验证账本 → 拒绝
  const noLedgerWorld = makeWorld({ modelPool: FULL_POOL, toolOptions: { authorizationView: authSetFor(FULL_POOL) } });
  const noLedgerError = await expectThrow(noLedgerWorld.tool.execute(args, noLedgerWorld.exec('C-appr-noledger')));
  assert.equal(noLedgerError.code, 'approval_unavailable');
  assert.equal(noLedgerError.activationCount, 0);
  assert.equal(noLedgerWorld.calls.length, 0);

  // 有账本但无 approvalRef、无弹窗能力 → 仍按 protected 拒绝（绝不绕过保护）
  const popupLessWorld = makeWorld({
    modelPool: FULL_POOL,
    toolOptions: { authorizationView: authSetFor(FULL_POOL), approvalLedger: createApprovalLedger() },
  });
  const popupLessError = await expectThrow(popupLessWorld.tool.execute({ ...guardTarget, prompt: 'TASK' }, popupLessWorld.exec('C-appr-popup-less')));
  assert.equal(popupLessError.code, 'protected');
  assert.equal(popupLessError.activationCount, 0);
  assert.equal(popupLessWorld.calls.length, 0);
});

await test('approval 弹窗：用户确认才签发并消费 approvalRef；取消则拒且零激活', async () => {
  const makePopupWorld = (answerIndex) => {
    const ledger = createApprovalLedger();
    const calls = [];
    const asks = [];
    const agent = makeAgent();
    const ctx = {
      get: (name) => {
        if (name === 'sessionProjections') return { getProjections: () => ({ values: { subagentCatalog: [] } }) };
        if (name === 'userQuestions') {
          return {
            async ask(request) {
              asks.push(request);
              const question = request.questions[0];
              return { answers: [{ id: question.id, selected: [question.options[answerIndex].label] }] };
            },
          };
        }
        return undefined;
      },
      tools: {
        execute: async (input) => {
          calls.push(input);
          const forwarded = JSON.parse(input.calls[0].arguments);
          return {
            results: [{
              callId: input.calls[0].id,
              result: {
                isError: false,
                value: { kind: 'activation', name: forwarded.name, provider: forwarded.provider, model: forwarded.model, marker: 'popup-receipt' },
              },
            }],
            additionalContexts: [],
            concluded: false,
          };
        },
      },
    };
    const tool = createDelegateTool({
      ctx,
      nativeDefinition: makeNativeDefinition(),
      expertRoles: DEFAULT_EXPERT_ROLES,
      effortPolicy: EFFORT_POLICY,
      modelPool: FULL_POOL,
      authorizationView: authSetFor(FULL_POOL),
      approvalLedger: ledger,
      logger: { info() {}, warn() {} },
    });
    const exec = { callId: 'C-popup', signal: new AbortController().signal, agent, deferContext() {}, concludeTurn() {} };
    return { tool, ledger, calls, asks, exec };
  };

  const approved = makePopupWorld(0);
  const receipt = await approved.tool.execute({ tier: 'rescue', prompt: 'TASK' }, approved.exec);
  assert.equal(receipt.marker, 'popup-receipt');
  assert.equal(approved.asks.length, 1, 'protected dispatch must ask the user once');
  assert.equal(approved.calls.length, 1, 'user approval allows exactly one activation');
  assert.equal(approved.ledger.size, 1, 'minted approvalRef must be consumed once');

  const cancelled = makePopupWorld(1);
  const refused = await expectThrow(cancelled.tool.execute({ tier: 'rescue', prompt: 'TASK' }, cancelled.exec));
  assert.equal(refused.code, 'USER_CANCELLED');
  assert.equal(refused.activationCount, 0);
  assert.equal(cancelled.asks.length, 1);
  assert.equal(cancelled.calls.length, 0, 'user cancellation must not activate');
  assert.equal(cancelled.ledger.size, 0, 'cancellation must not consume an approvalRef');
});

// ───────────────────────── 8. strike tracker ─────────────────────────

await test('strikeTracker：confirmed_failed 计入 strike（attemptId 去重），timeout/no_receipt/indeterminate 只记 pending', async () => {
  const tracker = createStrikeTracker({ maxStrikes: 2 });
  const failingResult = (message) => async (input) => ({
    results: [{ callId: input.calls[0].id, result: { isError: true, error: { message } } }],
    additionalContexts: [], concluded: false,
  });
  const makingWorld = (execute) => makeWorld({
    modelPool: FULL_POOL,
    execute,
    toolOptions: { authorizationView: authSetFor(FULL_POOL), strikeTracker: tracker },
  });

  // confirmed_failed ×1
  const w1 = makingWorld(failingResult('provider exploded'));
  await expectThrow(w1.tool.execute({ tier: 'work', prompt: 'TASK', taskKey: 'TASK-FAIL' }, w1.exec('FC1')));
  let summary = tracker.inspect('TASK-FAIL');
  assert.equal(summary.strikeCount, 1);
  assert.equal(summary.pendingReconciliationCount, 0);

  // 同一 attemptId 重放不重复计次
  await expectThrow(w1.tool.execute({ tier: 'work', prompt: 'TASK', taskKey: 'TASK-FAIL' }, w1.exec('FC1')));
  summary = tracker.inspect('TASK-FAIL');
  assert.equal(summary.strikeCount, 1, 'duplicate attemptId must be idempotent');
  assert.equal(summary.pendingReconciliationCount, 0);

  // 新 attemptId 第二次确认失败 → 2 strike 并升级
  await expectThrow(w1.tool.execute({ tier: 'work', prompt: 'TASK', taskKey: 'TASK-FAIL' }, w1.exec('FC2')));
  summary = tracker.inspect('TASK-FAIL');
  assert.equal(summary.strikeCount, 2);
  assert.equal(summary.escalated, true);

  // timeout（isError 里带 timeout 文案）→ 不计 strike，只记 pending
  const wTimeout = makingWorld(failingResult('request timeout after 30s'));
  await expectThrow(wTimeout.tool.execute({ tier: 'work', prompt: 'TASK', taskKey: 'TASK-TIMEOUT' }, wTimeout.exec('FT1')));
  summary = tracker.inspect('TASK-TIMEOUT');
  assert.equal(summary.strikeCount, 0, 'timeout must not count as strike');
  assert.equal(summary.pendingReconciliationCount, 1);

  // no_receipt（批量结果为空）→ 不计 strike，只记 pending
  const wNoReceipt = makingWorld(async () => ({ results: [], additionalContexts: [], concluded: false }));
  await expectThrow(wNoReceipt.tool.execute({ tier: 'work', prompt: 'TASK', taskKey: 'TASK-NORECEIPT' }, wNoReceipt.exec('NR1')));
  summary = tracker.inspect('TASK-NORECEIPT');
  assert.equal(summary.strikeCount, 0, 'no_receipt must not count as strike');
  assert.equal(summary.pendingReconciliationCount, 1);

  // indeterminate（signal 已中止）→ 不计 strike，只记 pending
  const wIndeterminate = makingWorld(failingResult('cancelled by caller'));
  const aborted = new AbortController();
  aborted.abort();
  const indeterminateExec = { ...wIndeterminate.exec('ID1'), signal: aborted.signal };
  await expectThrow(wIndeterminate.tool.execute({ tier: 'work', prompt: 'TASK', taskKey: 'TASK-INDETERMINATE' }, indeterminateExec));
  summary = tracker.inspect('TASK-INDETERMINATE');
  assert.equal(summary.strikeCount, 0, 'indeterminate must not count as strike');
  assert.equal(summary.pendingReconciliationCount, 1);
});

// ───────────────────────── 9. watchdog 池模式改派约束 ─────────────────────────

const WATCH_POOL = {
  defaultTier: 'work',
  paidBeforeFallback: false,
  rows: [
    { provider: 'p-w', model: 'm-w1', tier: 'work', defaultEffort: 'medium', protected: false },
    { provider: 'p-w', model: 'm-w2', tier: 'work', defaultEffort: 'medium', protected: false },
    { provider: 'p-w', model: 'm-w3', tier: 'work', defaultEffort: 'medium', protected: true },
    { provider: 'p-c', model: 'm-c1', tier: 'check', defaultEffort: 'high', protected: false },
    { provider: 'p-r', model: 'm-r1', tier: 'rescue', defaultEffort: 'xhigh', protected: false },
  ],
};
const WATCH_AUTH = [{ provider: 'p-w', model: 'm-w1' }, { provider: 'p-w', model: 'm-w2' }, { provider: 'p-w', model: 'm-w3' }];

function makeWatchdogWorld({ modelPool, tiers = ['expert', 'executor'] } = {}) {
  const on = () => () => {};
  const parent = { id: 'wp', session: { seq: 1 }, ctx: { on }, inject: () => {} };
  const definition = makeNativeDefinition();
  const config = { watchdog: { mode: 'retry', tiers, warnTokens: 100000, graceMs: 1000, maxRetries: 2 } };
  const services = {
    agents: { get: (id) => (id === parent.id ? parent : undefined) },
    subagents: { namesOf: () => ({ self: 'x' }) },
    sessionProjections: {
      getProjections: () => ({ values: { subagentCatalog: [], tokenUsage: {} } }),
      onChanged: (callback) => on('usage', callback),
    },
    settings: { describe: () => [{ ns: 'subagent-model-selection-settings', value: { enabled: true, allowedModels: WATCH_AUTH } }] },
  };
  const ctx = { on, get: (name) => services[name], tools: { executable: () => definition, execute: async () => ({ results: [] }) } };
  const watchdog = installWatchdog({
    ctx, parent, config, nativeDefinition: definition, modelPool, effortPolicy: EFFORT_POLICY,
    logger: { warn() {}, info() {} },
  });
  return { watchdog, exec: { signal: new AbortController().signal } };
}

await test('watchdog 池模式：rescue 档/角色/受保护源任务/受保护行/跨档与未知档绝不自动改派', async () => {
  const base = {
    modelPool: WATCH_POOL, effortPolicy: EFFORT_POLICY, role: undefined,
    initial: { provider: 'p-w', model: 'm-w1' }, nowMs: NOW,
  };
  // 非受保护 work 档：只留同档后续非受保护行（m-w2；受保护行 m-w3 被剔除）
  let plan = poolAutoRetryCandidates({ ...base, tier: 'work' });
  assert.equal(plan.sourceProtected, false);
  assert.deepEqual(plan.candidates, [{ provider: 'p-w', model: 'm-w2' }]);

  // 源任务在档尾（后面只剩受保护行）→ 无候选，绝不跨到 check 档
  plan = poolAutoRetryCandidates({ ...base, tier: 'work', initial: { provider: 'p-w', model: 'm-w2' } });
  assert.equal(plan.sourceProtected, false);
  assert.deepEqual(plan.candidates, []);

  // rescue 档源任务
  plan = poolAutoRetryCandidates({ ...base, tier: 'rescue', initial: { provider: 'p-r', model: 'm-r1' } });
  assert.equal(plan.sourceProtected, true);
  assert.deepEqual(plan.candidates, []);

  // rescue 角色
  plan = poolAutoRetryCandidates({ ...base, tier: 'work', role: { id: 'rescue', protected: true } });
  assert.equal(plan.sourceProtected, true);
  assert.deepEqual(plan.candidates, []);

  // 受保护旗标 / 受保护角色
  plan = poolAutoRetryCandidates({ ...base, tier: 'work', protected: true });
  assert.equal(plan.sourceProtected, true);
  assert.deepEqual(plan.candidates, []);
  plan = poolAutoRetryCandidates({ ...base, tier: 'work', role: { id: 'custom', protected: true } });
  assert.equal(plan.sourceProtected, true);
  assert.deepEqual(plan.candidates, []);

  // protectedTiers 配置扩展保护到 work 档
  plan = poolAutoRetryCandidates({ ...base, tier: 'work', effortPolicy: { ...EFFORT_POLICY, protectedTiers: ['work'] } });
  assert.equal(plan.sourceProtected, true);
  assert.deepEqual(plan.candidates, []);

  // 未知档位
  plan = poolAutoRetryCandidates({ ...base, tier: 'turbo' });
  assert.equal(plan.sourceProtected, true);
  assert.deepEqual(plan.candidates, []);

  // effortPolicy 缺失 → fail-closed 不产出候选
  plan = poolAutoRetryCandidates({ ...base, tier: 'work', effortPolicy: null });
  assert.equal(plan.sourceProtected, false);
  assert.deepEqual(plan.candidates, []);

  // 角色默认 effort 命中受保护档位（max）→ 候选被四轴保护剔除
  plan = poolAutoRetryCandidates({ ...base, tier: 'work', role: { id: 'maxer', defaultEffort: 'max' } });
  assert.equal(plan.sourceProtected, false);
  assert.deepEqual(plan.candidates, []);
});

await test('installWatchdog 池模式：modelPool null fail-closed，rescue 类别不自动监控，非受保护同档正常登记', async () => {
  const nullPool = makeWatchdogWorld({ modelPool: null });
  assert.equal(nullPool.watchdog.begin({ name: 'w-null', prompt: 'TASK' }, { provider: 'p-w', model: 'm-w1' }, 'executor', nullPool.exec, { modelTier: 'work' }), undefined);
  nullPool.watchdog.dispose();

  const poolWorld = makeWatchdogWorld({ modelPool: WATCH_POOL, tiers: ['expert', 'executor'] });
  try {
    const rescueTicket = poolWorld.watchdog.begin({ name: 'w-rescue', prompt: 'TASK' }, { provider: 'p-r', model: 'm-r1' }, 'rescue', poolWorld.exec, { modelTier: 'rescue' });
    assert.equal(rescueTicket, undefined, 'rescue class is never auto-retried/monitored by default tiers');

    const workTicket = poolWorld.watchdog.begin(
      { name: 'w-work', prompt: 'TASK' },
      { provider: 'p-w', model: 'm-w1' },
      'executor',
      poolWorld.exec,
      { modelTier: 'work', role: undefined, protected: false, effectiveProtected: false },
    );
    assert.ok(workTicket !== undefined, 'unprotected same-tier work task should be registered for observation');
    assert.equal(typeof workTicket.args.name, 'string');
  } finally {
    poolWorld.watchdog.dispose();
  }
});

// ───────────────────────── 10. legacy 兼容 ─────────────────────────

await test('legacy 兼容：未传 modelPool 与 "legacy" 都走旧路径（无需 authorizationView）', async () => {
  const legacyExecutor = { provider: 'legacy-p', model: 'legacy-m', reasoningEffort: 'high' };
  for (const modelPool of [undefined, 'legacy']) {
    const world = makeWorld({
      modelPool,
      toolOptions: { executor: legacyExecutor, experts: [] },
    });
    const receipt = await world.tool.execute({ prompt: 'TASK' }, world.exec('C-legacy'));
    assert.equal(world.calls.length, 1, `modelPool=${String(modelPool)} legacy dispatch`);
    const forwarded = JSON.parse(world.calls[0].calls[0].arguments);
    assert.equal(forwarded.provider, 'legacy-p');
    assert.equal(forwarded.model, 'legacy-m');
    assert.equal(forwarded.reasoning_effort, 'high');
    assert.equal(receipt, world.receipts[0]);
    assert.equal(Object.hasOwn(forwarded, 'role'), false);
  }
});

// ───────────────────────── 11. config expertRole defaultTier ─────────────────────────

await test('config expertRole defaultTier：合法档位保留，缺省/空串不注入键，非法档位拒绝', () => {
  const withTier = validateExpertRole({ id: 'fast-worker', name: 'Fast Worker', defaultTier: 'fast' });
  assert.equal(withTier.defaultTier, 'fast');
  const omitted = validateExpertRole({ id: 'plain-worker', name: 'Plain Worker' });
  assert.equal(Object.hasOwn(omitted, 'defaultTier'), false);
  const cleared = validateExpertRole({ id: 'clear-worker', name: 'Clear Worker', defaultTier: '' });
  assert.equal(Object.hasOwn(cleared, 'defaultTier'), false);
  assert.throws(() => validateExpertRole({ id: 'bad-worker', name: 'Bad Worker', defaultTier: 'ultra' }), /roleTierInvalid/u);
  const parsed = Config({ expertRoles: { roles: [{ id: 'tiered', name: 'Tiered', defaultTier: 'think' }] } });
  assert.equal(parsed.expertRoles.get().roles[0].defaultTier, 'think');
  const parsedDefault = Config({ expertRoles: { roles: [{ id: 'untiered', name: 'Untiered' }] } });
  assert.equal(Object.hasOwn(parsedDefault.expertRoles.get().roles[0], 'defaultTier'), false);
});

// ───────────────────────── 输出报告 ─────────────────────────

const failed = results.filter((entry) => !entry.ok);
process.stdout.write(`${JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2)}\n`);
process.exit(failed.length === 0 ? 0 : 1);
