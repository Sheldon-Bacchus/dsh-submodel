/**
 * public-profile-smoke.mjs —— 干净用户配置的确定性冒烟（plan V4）。
 *
 * 模拟"用户刚装好、还没写任何配置"的 profile，逐条断言 §4.3 的**四类 fail-fast 日志级别与文案**，
 * 以及注册结果、正文渲染。约束：不访问网络、不启动宿主、不触发真实 LLM、不碰任何真实 profile。
 *
 * 用法（包根）：
 *   node tests/unit/public-profile-smoke.mjs [lib 目录绝对路径]
 * stdout 为 JSON，退出码非 0 即失败。
 */
import { pathToFileURL } from 'node:url';
import { dirname as dirnamePath, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const here = dirnamePath(fileURLToPath(import.meta.url));
const libDir = process.argv[2] ?? resolvePath(here, '..', '..', 'lib');
const entry = await import(pathToFileURL(resolvePath(libDir, 'index.js')).href);
const packageRoot = resolvePath(here, '..', '..');
const clientSource = readFileSync(resolvePath(packageRoot, 'client.js'), 'utf8');
const configExports = await import(pathToFileURL(resolvePath(libDir, 'config.js')).href);
const policyExports = await import(pathToFileURL(resolvePath(libDir, 'policy.js')).href);
const cardsExports = await import(pathToFileURL(resolvePath(libDir, 'cards.js')).href);

const results = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail === undefined ? '' : String(detail) });
  } catch (error) {
    results.push({ name, ok: false, detail: `${error.name}: ${error.message}` });
  }
}
function assert(cond, message) {
  if (!cond) throw new Error(message ?? 'assertion failed');
}
function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message ?? 'not equal'}: got ${a}, want ${b}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 干净用户 profile 的宿主替身：只有官方服务，没有任何本包配置。 */
function makeHost({ nativeDefinition, modelSelectionVisible = true, presetService, candidates = [] }) {
  const logs = { info: [], warn: [], error: [] };
  const registered = [];
  const admission = new Map();
  const sections = [];
  const guards = [];
  const listeners = [];
  const assemblyListeners = [];
  const tools = {
    get: (name) => {
      if (name === 'subagent') return nativeDefinition;
      if (name === 'list_subagent_models') return modelSelectionVisible ? {} : undefined;
      return undefined;
    },
    register: (definition, options) => {
      registered.push(definition.name);
      admission.set(definition.name, options?.when);
      return () => {};
    },
    guard: (guard) => {
      guards.push(guard);
      return () => {};
    },
  };
  const get = (name) => {
    if (name === 'agents') return { list: () => candidates };
    if (name === 'agentPresets') return presetService;
    return undefined;
  };
  const fakeCtx = {
    logger: {
      info: (message) => logs.info.push(message),
      warn: (message) => logs.warn.push(message),
      error: (message) => logs.error.push(message),
    },
    tools,
    systemPrompt: {
      section: (definition) => { sections.push(definition); return () => {}; },
      getSectionOrder: (name) => (name === 'TEAM_POLICY' ? 600 : undefined),
    },
    on: (event, callback) => {
      listeners.push([event, callback]);
      return () => {};
    },
    get,
  };
  for (const candidate of candidates) {
    candidate.ctx = {
      get,
      tools,
      on: (event, listener) => {
        if (event === 'system-prompt/assemble') assemblyListeners.push(listener);
        return () => {};
      },
    };
  }
  return { fakeCtx, logs, registered, admission, guards, listeners, assemblyListeners, sections };
}

/** 干净的顶层 agent（durable header 判 root；requestHeader 只供执行期读 config）。 */
function rootCandidate() {
  return {
    id: 'clean-root',
    ctx: {},
    session: {
      header: { delegationDepth: 0 },
      requestHeader: () => ({ id: 's-clean', config: { provider: 'deepseek-official', model: 'deepseek-flash' } }),
    },
    options: { model: 'deepseek-flash' },
  };
}

const NATIVE_PARAMETERS = {
  type: 'object',
  properties: {
    description: { type: 'string' },
    prompt: { type: 'string' },
    provider: { type: 'string' },
    model: { type: 'string' },
  },
  required: ['description', 'prompt'],
};
function nativeWithRoute() {
  return { parameters: structuredClone(NATIVE_PARAMETERS), output: { schema: { type: 'object' }, render: () => [] } };
}
function nativeWithoutRoute() {
  return {
    parameters: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] },
    output: { schema: { type: 'object' }, render: () => [] },
  };
}

const CLEAN_EXECUTOR = { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' };

// ── ① executor 未配置：error 日志（文案逐字断言） ─────────────────────────────
await check('干净配置: executor 未配置 → error 文案逐字匹配，且不抛', () => {
  const host = makeHost({
    nativeDefinition: nativeWithRoute(),
    presetService: { composedPreset: () => 'standard' },
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true }));
  const expected =
    'dsh-swarm-system: config.executor.provider/model 未配置，自动委派不可用；可调用 `configure_swarm_system` 自动配置或按 README 的「配置」一节手动配置';
  assertEqual(host.logs.error, [expected], 'executor 未配置必须且只记一条 error（并指向自动配置向导）');
});

// ── ② 无 agentPresets 服务：每 agent 一次 warn ────────────────────────────────
await check('干净配置: 无 agentPresets 服务 → 每 agent 一次 warn（文案逐字）', async () => {
  const candidate = rootCandidate();
  const host = makeHost({ nativeDefinition: nativeWithRoute(), presetService: undefined, candidates: [candidate] });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true, executor: CLEAN_EXECUTOR }));
  await sleep(30);
  const expected = 'dsh-swarm-system: 当前 profile 无 agentPresets 服务，策略不生效';
  assertEqual(host.logs.warn.filter((m) => m === expected).length, 1, '每 agent 一次 warn');
  assertEqual(host.registered, [], '服务缺失时不得注册任何工具');
});

// ── ③ 原生 subagent 无 provider/model：warn 一次 + 不注册 delegate_task ───────
await check('干净配置: 原生 subagent 无选模参数 → warn 一次且不装 delegate_task（文案逐字）', async () => {
  const candidate = rootCandidate();
  const host = makeHost({
    nativeDefinition: nativeWithoutRoute(),
    presetService: { composedPreset: () => 'standard' },
    candidates: [candidate],
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true, executor: CLEAN_EXECUTOR }));
  await sleep(50);
  const expected = 'dsh-swarm-system: 原生 subagent 未暴露 provider/model，delegate_task 不安装';
  assertEqual(host.logs.warn.filter((m) => m === expected).length, 1, '每 agent 一次 warn');
  assertEqual(host.registered, [], '不得注册一个必然失败的 delegate_task');
});

// ── ④ list_subagent_models 不可见：info 一次 + 策略段不渲染，但工具仍装 ──────
await check('干净配置: 未启用官方模型选择 → info 一次且策略段不渲染（文案逐字）', async () => {
  const candidate = rootCandidate();
  const host = makeHost({
    nativeDefinition: nativeWithRoute(),
    modelSelectionVisible: false,
    presetService: { composedPreset: () => 'standard' },
    candidates: [candidate],
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true, executor: CLEAN_EXECUTOR }));
  await sleep(50);
  const expected = 'dsh-swarm-system: 本会话未启用官方 subagent 模型选择，策略段不渲染；请在设置中启用 subagent-model-selection';
  assert(host.registered.includes('delegate_task'), '工具仍按注册门控安装（只门控正文段）');
  assertEqual(host.assemblyListeners.length, 1, '必须挂上 assembly listener');
  const assembly = Object.freeze({
    variables: Object.freeze({ model: 'deepseek-flash' }),
    sections: Object.freeze([Object.freeze({ name: 'tool:model-routing', text: '' })]),
  });
  const resolved = await host.assemblyListeners[0](assembly, { agent: candidate, scope: candidate }, async () => assembly);
  assertEqual(resolved.sections[0].text, '', '工具不可见时策略段不得渲染');
  assertEqual(host.logs.info.filter((m) => m === expected).length, 1, '每 agent 一次 info');
});

// ── ⑤ 通用路由 + 原生工具带 provider/model：正常安装并渲染配置路由 ───────────
await check('干净配置: 通用路由正常安装，正文含配置的执行路由、不含任何本机路由名', async () => {
  const candidate = rootCandidate();
  const host = makeHost({
    nativeDefinition: nativeWithRoute(),
    presetService: { composedPreset: () => 'standard' },
    candidates: [candidate],
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true, executor: CLEAN_EXECUTOR }));
  await sleep(50);
  assert(host.registered.includes('delegate_task'), '顶层必须注册 delegate_task');
  assert(!host.registered.includes('send_message'), '本包不得重复注册官方控制工具');
  assert(host.guards.length >= 1, '必须注册子代 guard');
  assertEqual(host.assemblyListeners.length, 1);
  const assembly = Object.freeze({
    variables: Object.freeze({ model: 'example-main' }),
    sections: Object.freeze([Object.freeze({ name: 'tool:model-routing', text: '' })]),
  });
  const resolved = await host.assemblyListeners[0](assembly, { agent: candidate, scope: candidate }, async () => assembly);
  const text = resolved.sections[0].text;
  assert(text.includes('provider: "deepseek-official", model: "deepseek-flash"'), `正文必须注入配置的执行路由；实际: ${text.slice(0, 300)}`);
  for (const leaked of ['fixture-expert', 'fixture-main', 'fixture-fallback', 'fixture-executor', 'fixture-account']) {
    assert(!text.includes(leaked), `干净配置的正文不得出现本机路由名 ${leaked}`);
  }
  for (const name of ['list_agents', 'send_message', 'wait_agent', 'interrupt_agent', 'list_subagent_models']) {
    assert(!text.includes(name), `无步骤句柄时 visibleTools 仍为空，不得渲染 ${name} 指引`);
  }
  assertEqual(resolved.sections[0].interpolate, false, '策略段必须关闭插值');
});

// ── ⑥ 自动配置向导：executor 未配置时 root 可见 configure_swarm_system ────────────
await check('干净配置: executor 未配置 + 原生 subagent 可见 → 注册 configure_swarm_system', async () => {
  const candidate = rootCandidate();
  const host = makeHost({
    nativeDefinition: nativeWithRoute(),
    presetService: { composedPreset: () => 'standard' },
    candidates: [candidate],
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true }));
  await sleep(50);
  assert(
    host.registered.includes('configure_swarm_system'),
    `executor 未配置时顶层必须注册自动配置向导；实际注册: ${host.registered.join(',') || '空'}`,
  );
  assert(host.registered.includes('delegate_task'), 'delegate_task 仍要注册');
});

// ── ⑦ 自动配置向导：executor 已配置时不再注册 ────────────────────────────────
await check('干净配置: executor 已配置 → configure_swarm_system 不注册', async () => {
  const candidate = rootCandidate();
  const host = makeHost({
    nativeDefinition: nativeWithRoute(),
    presetService: { composedPreset: () => 'standard' },
    candidates: [candidate],
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true, executor: CLEAN_EXECUTOR }));
  await sleep(50);
  assert(
    !host.registered.includes('configure_swarm_system'),
    `executor 已配置时不得注册自动配置向导；实际注册: ${host.registered.join(',') || '空'}`,
  );
  assert(host.registered.includes('delegate_task'), 'delegate_task 仍要注册');
});

// ── ⑦b 新宿主 toolStep：声明控制策略段可见性与控制工具指引 ─────────────────────
await check('干净配置: 新宿主 toolStep 判定策略段可见性与控制工具指引', async () => {
  const candidate = rootCandidate();
  const host = makeHost({
    nativeDefinition: nativeWithRoute(),
    presetService: { composedPreset: () => 'standard' },
    candidates: [candidate],
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true, executor: CLEAN_EXECUTOR }));
  await sleep(50);
  const makeAssembly = () => Object.freeze({
    variables: Object.freeze({ model: 'example-main' }),
    sections: Object.freeze([Object.freeze({ name: 'tool:model-routing', text: '' })]),
  });
  const hiddenAssembly = makeAssembly();
  const hidden = await host.assemblyListeners[0](
    hiddenAssembly,
    { agent: candidate, scope: candidate, toolStep: { declares: () => false } },
    async () => hiddenAssembly,
  );
  assertEqual(hidden.sections[0].text, '', 'toolStep.declares 为 false 时策略段不得渲染');
  const visibleAssembly = makeAssembly();
  const visible = await host.assemblyListeners[0](
    visibleAssembly,
    { agent: candidate, scope: candidate, toolStep: { declares: (definition) => definition !== undefined } },
    async () => visibleAssembly,
  );
  const text = visible.sections[0].text;
  assert(text.includes('provider: "deepseek-official", model: "deepseek-flash"'), '新宿主下策略正文仍按配置渲染');
  assert(text.includes('用 `list_subagent_models`'), '新宿主按 toolStep 声明渲染控制工具指引');
  assert(!text.includes('用 `list_agents'), '未声明的控制工具不得显示');
});

// ── ⑧ 团队队形自检默认开启；显式关闭可回滚 ──────────────────────────────────────
await check('干净配置: teamFit 默认开启 → 注册策略段与自检段（601）', async () => {
  const candidate = rootCandidate();
  const host = makeHost({
    nativeDefinition: nativeWithRoute(),
    presetService: { composedPreset: () => 'standard' },
    candidates: [candidate],
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true, executor: CLEAN_EXECUTOR }));
  await sleep(50);
  assertEqual(
    host.sections.map((section) => [section.name, section.order]),
    [
      ['tool:model-routing', 2850],
      ['tool:team-fit', 601],
    ],
    '干净配置不写 teamFit 时也应注册团队队形自检段（teamFit.enabled 默认 true）',
  );
});
await check('干净配置: 显式 teamFit.enabled=false → 只注册策略段，可回滚', async () => {
  const candidate = rootCandidate();
  const host = makeHost({
    nativeDefinition: nativeWithRoute(),
    presetService: { composedPreset: () => 'standard' },
    candidates: [candidate],
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true, executor: CLEAN_EXECUTOR, teamFit: { enabled: false } }));
  await sleep(50);
  assertEqual(
    host.sections.map((section) => section.name),
    ['tool:model-routing'],
    '显式关闭后不得注册 tool:team-fit',
  );
});

// ── ⑨ AC-08 + G2：设置页静态契约（不启动宿主、不联网、不新增依赖） ─────────────
/** Slice a {...} literal starting at `start`, honoring quotes so JS text inside strings does not confuse depth. */
function sliceBraces(source, start) {
  let depth = 0;
  let quote = null;
  let escape = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote !== null) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error('unbalanced braces in client.js');
}
/** Slice a [...] literal starting at `start` (nested brackets and string contents tolerated). */
function sliceBrackets(source, start) {
  let depth = 0;
  let quote = null;
  let escape = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote !== null) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '[') depth++;
    else if (ch === ']') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error('unbalanced brackets in client.js');
}
function extractLiteral(marker, kind) {
  const at = clientSource.indexOf(marker);
  assert(at >= 0, `client.js must define ${marker.trim()}`);
  const rest = clientSource.slice(at + marker.length);
  const start = kind === 'array' ? rest.indexOf('[') : rest.indexOf('{');
  assert(start >= 0, `${marker.trim()} must be a ${kind} literal`);
  return kind === 'array' ? sliceBrackets(rest, start) : sliceBraces(rest, start);
}
const UI_EFFORT_TIERS = () => new Function(`return ${extractLiteral('const UI_EFFORT_TIERS = ', 'array')}`)();
const UI_DEFAULT_EXPERT_ROLES = () => new Function(`return ${extractLiteral('const UI_DEFAULT_EXPERT_ROLES = ', 'array')}`)();
const UI_MODEL_TIERS = () => new Function(`return ${extractLiteral('const UI_MODEL_TIERS = ', 'array')}`)();
const UI_CORE_MODEL_TIERS = () => new Function(`return ${extractLiteral('const UI_CORE_MODEL_TIERS = ', 'array')}`)();
const UI_EDGE_MODEL_TIERS = () => new Function(`return ${extractLiteral('const UI_EDGE_MODEL_TIERS = ', 'array')}`)();
const UI_MODEL_POOL_DEFAULTS = () => new Function(`return ${extractLiteral('const UI_MODEL_POOL_DEFAULTS = ', 'object')}`)();
const UI_ROLE_DEFAULT_TIERS = () => new Function(`return ${extractLiteral('const UI_ROLE_DEFAULT_TIERS = ', 'object')}`)();
const UI_DEFAULT_TEAM_CARDS = () => new Function(`return ${extractLiteral('const UI_DEFAULT_TEAM_CARDS = ', 'array')}`)();
const UI_POLICY_DEFAULTS = () => new Function(
  `return ${sliceBraces(clientSource, clientSource.indexOf('{', clientSource.indexOf('const UI_EFFORT_POLICY_DEFAULTS = ')))}`,
)();
// client-side composite default: lib's EFFORT_POLICY_DEFAULTS plus the separate DEFAULT_PROTECTED_TIERS.
const expectedPolicyDefaults = () => ({
  protectedEfforts: [...policyExports.EFFORT_POLICY_DEFAULTS.protectedEfforts],
  protectedTiers: [...policyExports.DEFAULT_PROTECTED_TIERS],
  protectRescueRole: policyExports.EFFORT_POLICY_DEFAULTS.protectRescueRole,
  preferHeterogeneousReview: policyExports.EFFORT_POLICY_DEFAULTS.preferHeterogeneousReview,
});

await check('静态契约: EN/ZH 字典键集合完全对称且含 P3 全部新增键', () => {
  const dictAt = clientSource.indexOf('const dictionaries = ');
  assert(dictAt >= 0, 'client.js must define dictionaries');
  const literal = sliceBraces(clientSource, clientSource.indexOf('{', dictAt));
  const dictionaries = new Function(`return ${literal}`)();
  assertEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort(), 'EN/ZH dictionary keys must match exactly');
  const required = [
    'expertRoles', 'expertRolesHelp', 'effortPolicy', 'protectedEfforts', 'protectedEffortsHelp',
    'protectRescueRole', 'protectRescueRoleHelp', 'preferHeterogeneousReview', 'preferHeterogeneousReviewHelp',
    'roleId', 'roleName', 'roleDescription', 'roleGroup', 'roleGroupExecutors', 'roleGroupExperts', 'roleDefaultEffort',
    'rolePrompt', 'roleProtected', 'roleBuiltIn', 'roleCustom', 'roleBinding', 'roleNoBinding', 'roleBindingHelp',
    'addRole', 'restoreDefaultRoles', 'restoreRolesConfirm', 'rolesEmpty',
    'roleIdInvalid', 'roleIdReserved', 'roleIdDuplicate', 'roleNameRequired', 'roleNameTooLong',
    'roleDescriptionTooLong', 'rolePromptTooLong', 'roleBindingPair', 'roleBindingUnavailable',
    'protectedTag', 'effortUnsupported', 'effortLow', 'effortMedium', 'effortHigh', 'effortXhigh', 'effortMax',
    'rolesOverview', 'protectionOverview', 'protectionNone', 'on', 'off', 'invalidRoles', 'invalidPolicy',
    'allowProtectedLabel', 'allowProtectedHelp', 'protectedBlocked', 'retryProtected',
    'roleNameControl', 'roleDescriptionControl', 'rolePromptControl', 'roleShapeInvalid', 'roleBuiltInInvalid',
    'roleBindingInvalid', 'roleProtectedInvalid', 'rolesCorrupt',
  ];
  for (const key of required) {
    assert(typeof dictionaries.en[key] === 'string' && dictionaries.en[key].length > 0, `EN dictionary missing ${key}`);
    assert(typeof dictionaries.zh[key] === 'string' && dictionaries.zh[key].length > 0, `ZH dictionary missing ${key}`);
  }
  return `${Object.keys(dictionaries.en).length} keys symmetric`;
});

await check('静态契约: UI_EFFORT_TIERS 与 lib/config.js EFFORT_TIERS 一致', () => {
  assertEqual(UI_EFFORT_TIERS(), [...configExports.EFFORT_TIERS], 'client tiers must mirror EFFORT_TIERS');
  assertEqual(UI_EFFORT_TIERS(), ['low', 'medium', 'high', 'xhigh', 'max'], 'tier order is fixed');
  const policyAt = clientSource.indexOf('const UI_EFFORT_POLICY_DEFAULTS = ');
  assert(policyAt >= 0, 'client.js must define UI_EFFORT_POLICY_DEFAULTS');
  const policyLiteral = sliceBraces(clientSource, clientSource.indexOf('{', policyAt));
  const uiPolicyDefaults = new Function(`return ${policyLiteral}`)();
  assertEqual(uiPolicyDefaults, expectedPolicyDefaults(), 'policy defaults must mirror lib/config.js plus the protectedTiers default');
  assertEqual(uiPolicyDefaults.protectedTiers, [...policyExports.DEFAULT_PROTECTED_TIERS], 'protectedTiers must mirror lib/policy.js DEFAULT_PROTECTED_TIERS');
});

await check('静态契约: UI_DEFAULT_EXPERT_ROLES 与 DEFAULT_EXPERT_ROLES 9 项一致且无私有模型名', () => {
  const uiRoles = UI_DEFAULT_EXPERT_ROLES();
  assertEqual(uiRoles, JSON.parse(JSON.stringify(configExports.DEFAULT_EXPERT_ROLES)), 'built-in roles must mirror lib/config.js');
  assertEqual(uiRoles.length, 9, 'nine built-in roles');
  assertEqual(uiRoles.map((role) => role.id), ['planner', 'researcher', 'implementer', 'frontend', 'backend', 'integrator', 'reviewer', 'verifier', 'rescue'], 'built-in role ids');
  for (const role of uiRoles) {
    assertEqual(role.provider, '', `${role.id} provider must stay empty`);
    assertEqual(role.model, '', `${role.id} model must stay empty`);
    assertEqual(role.builtIn, true, `${role.id} builtIn flag`);
  }
  assert(uiRoles.filter((role) => role.protected === true).length === 1, 'exactly rescue starts protected');
});

await check('静态契约: fields 含全部字段、P3 与新 UI 组件及焦点恢复逻辑存在', () => {
  const match = /const fields = \[([^\]]*)\]/.exec(clientSource);
  assert(match, 'client.js must define fields');
  const names = match[1].split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  assertEqual(names, ['modelGroups', 'modelPool', 'expertRoles', 'effortPolicy', 'watchdog', 'teamCards'], 'save patch covers all fields in order');
  assertEqual(JSON.parse(JSON.stringify(configExports.SETUP_FIELDS)), ['modelGroups', 'economyRoutes', 'effortPolicy', 'expertRoles'], 'legacy SETUP_FIELDS stays untouched');
  for (const needle of [
    'function EffortPolicyFields', 'function ExpertRolesFields', 'function RoleAndEffortFields', 'function EffortTier',
    'focusAfterRemoveRole', 'data-swarm-system-role-remove', 'data-swarm-system-role-add', 'data-swarm-system-role-edit',
    'data-swarm-system-invalid', 'aria-disabled', 'protectedTag', 'effortUnsupported', 'protectedEfforts.includes',
    "change('expertRoles', 'defaults')", 'restoreRolesConfirm', 'reviewOverlap', 'normalizeField', 'authorizationRows(',
    'invalidRoles', 'invalidPolicy',
  ]) {
    assert(clientSource.includes(needle), `client.js must contain ${needle}`);
  }
  assert(/const known = catalog\.has\(keyOf\(row\)\)/.test(clientSource), 'tier support must come from catalog.has(keyOf(row))');
  assert(/const efforts = entry\?\.efforts \?\? \[\]/.test(clientSource), 'tier labels come from the catalog effort names');
  return `${names.length} fields wired`;
});

await check('静态契约: client.js 零额外运行时依赖，package.json 未新增依赖', () => {
  const requires = [...clientSource.matchAll(/require\(([^)]*)\)/g)].map((item) => item[1].trim().replace(/^['"]|['"]$/g, ''));
  assertEqual([...new Set(requires)], ['react'], 'client.js may only require react');
  const pkg = JSON.parse(readFileSync(resolvePath(packageRoot, 'package.json'), 'utf8'));
  assertEqual(Object.keys(pkg.dependencies ?? {}), [], 'no runtime dependencies allowed');
  assertEqual(Object.keys(pkg.peerDependencies ?? {}), ['@deepseek-ai/schemastery'], 'peer dependencies unchanged');
  assertEqual(Object.keys(pkg.devDependencies ?? {}), ['@deepseek-ai/schemastery'], 'dev dependencies unchanged');
  const localeEn = JSON.parse(readFileSync(resolvePath(packageRoot, 'locale', 'en.json'), 'utf8'));
  assertEqual(Object.keys(localeEn).sort(), ['meta'], 'locale stays metadata-only');
});

await check('静态契约: 统一 5 档模型池/受保护档位/角色默认档位/队形卡片与 lib 镜像一致', () => {
  assertEqual(UI_MODEL_TIERS(), [...policyExports.MODEL_TIERS], 'UI_MODEL_TIERS must mirror lib/policy.js MODEL_TIERS');
  assertEqual(UI_MODEL_TIERS(), ['fast', 'work', 'check', 'think', 'rescue'], 'model tier order is fixed');
  assertEqual(UI_CORE_MODEL_TIERS(), ['work', 'check', 'think'], 'core tiers are work/check/think');
  assertEqual(UI_EDGE_MODEL_TIERS(), ['fast', 'rescue'], 'edge tiers are fast/rescue');
  assertEqual(UI_MODEL_POOL_DEFAULTS(), JSON.parse(JSON.stringify(policyExports.MODEL_POOL_DEFAULTS)), 'pool defaults mirror lib/policy.js');
  assertEqual(UI_ROLE_DEFAULT_TIERS(), JSON.parse(JSON.stringify(policyExports.ROLE_DEFAULT_TIERS)), 'role default tiers mirror lib/policy.js');
  assertEqual(UI_POLICY_DEFAULTS().protectedTiers, [...policyExports.DEFAULT_PROTECTED_TIERS], 'UI protectedTiers mirrors DEFAULT_PROTECTED_TIERS');
  assertEqual(UI_DEFAULT_TEAM_CARDS(), JSON.parse(JSON.stringify(cardsExports.DEFAULT_TEAM_CARDS)), 'default team cards mirror lib/cards.js');
  assertEqual(UI_DEFAULT_TEAM_CARDS().length, 4, 'four default team cards');
  assertEqual([...cardsExports.CARD_MODES], ['serial', 'partial_parallel', 'parallel'], 'card modes mirror lib/cards.js');
  return 'tiers, pool defaults, role tiers and cards aligned';
});

await check('静态契约: 新增 EN/ZH 字典键对称、非空且不含私有模型名', () => {
  const dictAt = clientSource.indexOf('const dictionaries = ');
  assert(dictAt >= 0, 'client.js must define dictionaries');
  const dictionaries = new Function(`return ${sliceBraces(clientSource, clientSource.indexOf('{', dictAt))}`)();
  assertEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort(), 'EN/ZH dictionary keys must match exactly');
  const required = [
    'tierFast', 'tierWork', 'tierCheck', 'tierThink', 'tierRescue',
    'tierFastHelp', 'tierWorkHelp', 'tierCheckHelp', 'tierThinkHelp', 'tierRescueHelp',
    'modelPool', 'modelPoolHelp', 'coreTiers', 'edgeTiers', 'modelPoolLegacy', 'legacyPoolNotice',
    'switchToModelPool', 'poolOverview', 'poolLegacyOverview', 'poolEdgeCount', 'poolEmpty', 'modelPoolCorrupt',
    'poolDefaultTier', 'poolProvider', 'poolModel', 'poolTier', 'poolPreferred', 'poolProtected',
    'poolCostWeight', 'poolNote', 'poolNotePlaceholder', 'poolAdd', 'poolChoose', 'poolRowCount', 'poolEdgeToggle',
    'poolInvalid', 'poolRowInvalid', 'poolProviderInvalid', 'poolModelInvalid', 'poolTierInvalid',
    'poolDuplicate', 'poolCostInvalid', 'poolNoteInvalid', 'poolEffortInvalid',
    'roleDefaultTier', 'roleTierInherit', 'roleTierInvalid', 'roleDefaultTierHelp',
    'teamCards', 'teamCardsHelp', 'teamCardsCorrupt', 'teamCardsDefaults', 'teamCardsCustom', 'teamCardsBuiltIn',
    'cardMode', 'cardModeSerial', 'cardModePartialParallel', 'cardModeParallel', 'cardSlots', 'cardSlotCount',
    'cardSlotRange', 'cardSlotWhenAlways', 'cardSlotWhenBlocked', 'cardReadOnly', 'cardBlockedBy', 'cardTier',
    'cardNoSlots', 'cardWriteScopes', 'cardWriteScopeConflict', 'cardWriteScopeNone', 'cardWriteScopeHint',
    'zeroActivationPreview', 'zeroActivationPreviewHelp',
    'protectedModelTiers', 'protectedModelTiersHelp', 'protectedModelTiersOverview', 'protectedEffortsOverview',
    'tierVsEffort', 'invalidCards', 'invalidPool',
  ];
  for (const key of required) {
    assert(typeof dictionaries.en[key] === 'string' && dictionaries.en[key].length > 0, `EN dictionary missing ${key}`);
    assert(typeof dictionaries.zh[key] === 'string' && dictionaries.zh[key].length > 0, `ZH dictionary missing ${key}`);
  }
  const text = [...Object.values(dictionaries.en), ...Object.values(dictionaries.zh)].join('\n').toLowerCase();
  for (const leaked of ['deepseek', 'claude', 'gpt-', 'gemini', 'openai', 'anthropic', 'fixture-']) {
    assert(!text.includes(leaked), `dictionaries must not contain a private model name: ${leaked}`);
  }
  return `${required.length} new keys symmetric, no private names`;
});

await check('静态契约: 四区 UI 标记、受保护档位与「模型档位 ≠ 思考强度」文案存在，且不宣称一键批派发', () => {
  const needles = [
    'function UnifiedPoolFields', 'function TeamCardsFields', 'function RoleAndEffortFields',
    'data-swarm-system-pool', 'data-swarm-system-pool-switch', 'data-swarm-system-pool-tier-group',
    'data-swarm-system-pool-up', 'data-swarm-system-pool-down', 'data-swarm-system-pool-remove',
    'data-swarm-system-pool-add', 'data-swarm-system-pool-toggle', 'aria-expanded', 'aria-disabled',
    'data-swarm-system-pool-corrupt', 'data-swarm-system-pool-errors',
    'data-swarm-system-protected-tiers', 'data-swarm-system-protected-tier', 'data-swarm-system-tier-vs-effort',
    'data-swarm-system-team-cards', 'data-swarm-system-team-card', 'data-swarm-system-card-mode',
    'data-swarm-system-card-slot', 'data-swarm-system-card-conflicts', 'data-swarm-system-zero-activation',
    'detectWriteScopeConflicts', 'UI_CORE_MODEL_TIERS', 'UI_EDGE_MODEL_TIERS',
    'protectedTiers', 'defaultTier', 'teamCards', 'modelPool', 'invalidPool', 'invalidCards',
  ];
  for (const needle of needles) assert(clientSource.includes(needle), `client.js must contain ${needle}`);
  const dictAt = clientSource.indexOf('const dictionaries = ');
  const dictionaries = new Function(`return ${sliceBraces(clientSource, clientSource.indexOf('{', dictAt))}`)();
  assert(dictionaries.en.tierVsEffort.includes('independent dimensions'), 'EN copy must distinguish model tier from reasoning effort');
  assert(dictionaries.zh.tierVsEffort.includes('独立维度'), 'ZH copy must distinguish model tier from reasoning effort');
  assert(dictionaries.en.protectedModelTiers.includes('model tiers'), 'EN protected model tier title must be distinct');
  assert(dictionaries.zh.protectedModelTiers.includes('模型档位'), 'ZH protected model tier title must be distinct');
  assert(dictionaries.en.zeroActivationPreview.toLowerCase().includes('confirmation'), 'zero-activation preview must name explicit confirmation');
  assert(dictionaries.zh.zeroActivationPreview.includes('弹窗') && dictionaries.zh.zeroActivationPreview.includes('确认'), 'ZH zero-activation preview must name the confirmation dialog');
  for (const claim of ['一键批派发', '一键派发', 'batchDispatch', 'dispatchAll']) {
    assert(!clientSource.includes(claim), `UI must not claim automated batch dispatch: ${claim}`);
  }
  return 'four-zone markers and no-batch-dispatch copy verified';
});

// ── ⑩ 行为级契约：直接执行 client.js 中打标出的纯逻辑块（不渲染 React、不启动宿主） ──
const ROLE_ID_PATTERN = (() => {
  const match = /const UI_ROLE_ID_PATTERN = (\/.*\/);/.exec(clientSource);
  assert(match, 'client.js must define UI_ROLE_ID_PATTERN');
  return new Function(`return ${match[1]}`)();
})();
function logicBlock(tag) {
  const open = `// <${tag}>`;
  const close = `// </${tag}>`;
  const start = clientSource.indexOf(open);
  const end = clientSource.indexOf(close);
  assert(start >= 0 && end > start, `client.js must expose ${open} … ${close}`);
  return clientSource.slice(start + open.length, end);
}
function loadClientLogic() {
  const body = `${logicBlock('swarm-system-logic')}\n${logicBlock('swarm-system-roles-logic')}
return { hasPair, keyOf, pair, labelOf, isReady, normalizePolicy, readSavedEffortPolicy, readSavedExpertRoles,
  roleTable, rolesOf, rolesCorrupt, normalizeField, roleIdent, roleErrors, effortEntry, tierOptions,
  extraEffortOption, writeScopesOverlap, detectWriteScopeConflicts, poolState, normalizePool, legacyPoolRows,
  roleTierOf, teamCardsOf, grantModels, makeGrantGuard };`;
  const element = (tag, props, ...children) => ({ tag, props: props ?? null, children });
  return new Function('UI_EFFORT_TIERS', 'UI_MODEL_TIERS', 'UI_CORE_MODEL_TIERS', 'UI_EDGE_MODEL_TIERS',
    'UI_MODEL_POOL_DEFAULTS', 'UI_ROLE_DEFAULT_TIERS', 'UI_DEFAULT_TEAM_CARDS', 'UI_ROLE_ID_PATTERN',
    'UI_EFFORT_POLICY_DEFAULTS', 'UI_DEFAULT_EXPERT_ROLES', 'element', body)(
    UI_EFFORT_TIERS(), UI_MODEL_TIERS(), UI_CORE_MODEL_TIERS(), UI_EDGE_MODEL_TIERS(),
    UI_MODEL_POOL_DEFAULTS(), UI_ROLE_DEFAULT_TIERS(), UI_DEFAULT_TEAM_CARDS(), ROLE_ID_PATTERN,
    UI_POLICY_DEFAULTS(), UI_DEFAULT_EXPERT_ROLES(), element,
  );
}
const optionText = (option) => option.children.join('');
const okAuth = (value = {}, revision = 1) => ({ status: 'ready', value, revision, writable: true });

// Run the real slot registration, component renders and event handlers without a browser or a host.
function makeClientHarness(saved) {
  let hook = 0;
  let hooks;
  let panel;
  let dictionaries;
  let generation = 1;
  const frames = [];
  const react = {
    createElement: (tag, props, ...children) => ({ tag, props: props ?? {}, children }),
    useEffect: () => {},
    useId: () => 'fixture-id',
    useState(initial) {
      const index = hook++;
      const state = hooks;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next; }];
    },
    useRef(initial) {
      const index = hook++;
      return hooks[index] ??= { current: initial };
    },
    useSyncExternalStore: (_subscribe, read) => read(),
  };
  const store = getSnapshot => ({ getSnapshot });
  const writes = [];
  const form = {
    ...store(() => saved),
    async mutate(operations, revision) {
      writes.push({ operations, revision });
      for (const operation of operations) saved.value[operation.path[0]] = operation.value;
      return true;
    },
  };
  const window = { __ModuleLoader__: { load: ({ factory }) => factory(() => react).apply({
    effect: run => run(),
    locale: { register: (_namespace, value) => { dictionaries = value; } },
    inject: (_keys, run) => run({
      configForms: {
        get: key => key === 'swarm-system' ? form : store(() => ({ status: 'unavailable' })),
        describe: () => store(() => ({})),
      },
      connection: { generation: store(() => generation) },
    }),
    slots: {
      inject: (_key, run) => run(),
      register: ({ name }, render) => { if (name === 'plugins.bundle.config') panel = render; },
    },
  }) } };
  new Function('window', 'requestAnimationFrame', clientSource)(window, callback => frames.push(callback));
  const translate = (lang, key, values) => (dictionaries[lang][key] ?? key)
    .replace(/\{(\w+)\}/g, (placeholder, name) => values?.[name] ?? placeholder);
  const render = (component, state = []) => {
    hooks = state;
    hook = 0;
    return component.tag(component.props);
  };
  return {
    editor: (lang = 'en') => panel({ view: 'page', t: (key, values) => translate(lang, key, values) }),
    render, translate, frames, writes, receive: snapshot => { saved = snapshot; },
    reconnect: () => { generation++; },
    read: () => saved,
  };
}

function findClientNode(node, match) {
  if (!node || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) return node.map(child => findClientNode(child, match)).find(Boolean);
  return match(node) ? node : findClientNode(node.children, match);
}
const nodeProp = (node, key, value = '') => findClientNode(node, item => item.props[key] === value);
const clientComponent = (node, name) => findClientNode(node, item => item.tag?.name === name);
const clientText = node => Array.isArray(node) ? node.map(clientText).join(' ')
  : typeof node === 'string' ? node : node?.children ? clientText(node.children) : '';
const clientPool = (...rows) => ({ defaultTier: 'work', paidBeforeFallback: false, rows });
const clientRoute = (tier, model = 'example') => ({ provider: 'fixture', model, tier });
const clientForm = (ui, state, lang = 'en') => findClientNode(ui.render(ui.editor(lang), state), node => node.tag === 'form');
const clientButton = (form, label) => findClientNode(form, node => node.tag === 'button' && clientText(node) === label);
const clientSubmit = (form) => form.props.onSubmit({ preventDefault() {} });

await check('L3-08/L3-12 regression: deleted roles are unavailable and slot labels follow the active locale', () => {
  const ui = makeClientHarness(okAuth({}));
  const roles = UI_DEFAULT_EXPERT_ROLES();
  const slot = (lang, expertRoles) => {
    ui.receive(okAuth({ expertRoles }));
    const editor = ui.render(ui.editor(lang));
    const roleFields = ui.render(clientComponent(editor, 'RoleAndEffortFields'));
    return nodeProp(ui.render(clientComponent(roleFields, 'TeamCardsFields')), 'data-swarm-system-card-slot', 'implementer');
  };
  assert(clientText(slot('en', 'defaults')).includes('Role: implementer'), 'English role label is rendered');
  const missing = slot('zh', { roles: roles.filter(role => role.id !== 'implementer') });
  assert(clientText(missing).includes('角色：implementer'), 'Chinese role label is rendered');
  assert(clientText(missing).includes('不可执行'), 'slot with deleted role explicitly says it cannot execute');
  assert(!clientText(missing).includes(ui.translate('zh', 'tierWork')), 'missing role does not advertise a fallback tier');
  assert(!clientText(slot('zh', 'defaults')).includes('不可执行'), 'restoring the role clears the warning');
});

await check('L3-12 regression: deleting the final pool row focuses the enabled picker or tier heading', () => {
  for (const available of [false, true]) {
    const ui = makeClientHarness(okAuth({ modelPool: clientPool(clientRoute('work')) }));
    const modelFields = ui.render(clientComponent(ui.render(ui.editor()), 'ModelFields'));
    const pool = clientComponent(modelFields, 'UnifiedPoolFields');
    const models = available ? [clientRoute('work', 'available')] : [];
    const state = [];
    pool.props = { ...pool.props, models, change: (_field, next) => { pool.props.value = next; } };
    const before = ui.render(pool, state);
    nodeProp(before, 'data-swarm-system-pool-remove', '0').props.onClick();
    const after = ui.render(pool, state);
    const picker = nodeProp(ui.render(findClientNode(after, node => node.tag?.name === 'PickModel'
      && node.props.pickerProps['data-swarm-system-pool-add'] === 'work')), 'data-swarm-system-pool-add', 'work');
    assertEqual(picker.props.disabled, !available, 'the picker actually reflects the model catalog');
    const tier = nodeProp(after, 'data-swarm-system-pool-tier-group', 'work');
    const heading = findClientNode(tier, node => node.tag === 'h5');
    let focused;
    const pickerElement = { disabled: picker.props.disabled, focus: () => { if (!picker.props.disabled) focused = 'picker'; } };
    const headingElement = { focus: () => { if (heading.props.tabIndex === -1) focused = 'heading'; } };
    const pickerSelector = '[data-swarm-system-pool-add="work"]';
    const headingSelector = '[data-swarm-system-pool-tier-group="work"] h5';
    const selectors = [];
    after.props.ref.current = { querySelector(selector) {
      selectors.push(selector);
      return selector === pickerSelector ? pickerElement : selector === headingSelector ? headingElement : null;
    } };
    ui.frames.shift()();
    assertEqual(selectors, available ? [pickerSelector] : [pickerSelector, headingSelector], 'focus queries only the actual picker and tier heading');
    assertEqual(focused, available ? 'picker' : 'heading', 'focus lands in the edited tier instead of the page body');
  }
});

await check('L3-13 regression: reviewing a conflicting cross-tier move cannot write, even on direct submit', async () => {
  const initial = okAuth({ modelPool: clientPool(clientRoute('fast')) });
  const ui = makeClientHarness(initial);
  const state = [];
  const form = (lang) => clientForm(ui, state, lang);
  const saveButton = node => nodeProp(node, 'type', 'submit');
  const review = () => findClientNode(form(), node => node.tag === 'button' && clientText(node) === ui.translate('en', 'retain'));
  const submit = () => form().props.onSubmit({ preventDefault() {} });
  clientComponent(form(), 'ModelFields').props.change('modelPool', clientPool(clientRoute('think')));
  ui.receive(okAuth({ modelPool: clientPool(clientRoute('work')) }, 2));
  assertEqual(saveButton(form()).props.disabled, true, 'a stale draft cannot save');
  review().props.onClick();
  assertEqual(saveButton(form()).props.disabled, true, 'review does not unlock a conflicting draft');
  assert(clientText(form()).includes('Discard'), 'review offers a way to recover');
  assertEqual(clientText(nodeProp(form(), 'role', 'alert').children[0]),
    'The model pool also changed elsewhere. Saving is blocked to protect the saved pool. Discard the draft to start from the saved settings.',
    'the English banner identifies the pool conflict and recovery precisely');
  assertEqual(clientText(nodeProp(form('zh'), 'role', 'alert').children[0]),
    '模型池在别处也有修改。为保留已保存的模型池，当前无法保存。请放弃草稿，再从已保存的设置开始编辑。',
    'the Chinese banner identifies the pool conflict and recovery precisely');
  review()?.props.onClick();
  await submit();
  assertEqual(ui.writes, [], 'no conflicting write reaches the host');
  assertEqual(ui.read().value.modelPool.rows, [clientRoute('work')], 'first write is intact and route appears exactly once');
  findClientNode(form(), node => node.tag === 'button' && clientText(node) === ui.translate('en', 'discard')).props.onClick();
  clientComponent(form(), 'ModelFields').props.change('modelPool', clientPool(clientRoute('think')));
  ui.receive(okAuth({ modelPool: clientPool(clientRoute('work')), expertRoles: 'defaults' }, 3));
  review().props.onClick();
  assertEqual(saveButton(form()).props.disabled, false, 'an unrelated newer revision still permits a reviewed save');
  await submit();
  assertEqual(ui.writes.map(write => write.revision), [3], 'legitimate save uses the reviewed revision');
  assertEqual(ui.read().value.modelPool.rows.map(row => row.tier), ['think'], 'legitimate change persists');
});

await check('L3-13 regression: a same-revision reconnect blocks direct submit until review', async () => {
  const saved = { modelPool: clientPool(clientRoute('fast')) };
  const ui = makeClientHarness(okAuth(saved));
  const state = [];
  const form = () => clientForm(ui, state);
  const localPool = clientPool(clientRoute('think'));
  clientComponent(form(), 'ModelFields').props.change('modelPool', localPool);
  ui.reconnect();
  ui.receive(okAuth(structuredClone(saved)));
  assertEqual(ui.read().revision, 1, 'the new connection reports the same revision');
  assertEqual(nodeProp(form(), 'type', 'submit').props.disabled, true, 'reconnect marks the draft stale');
  await clientSubmit(form());
  assertEqual(ui.writes, [], 'direct submit cannot write a draft from the previous connection');
  clientButton(form(), ui.translate('en', 'retain')).props.onClick();
  assertEqual(nodeProp(form(), 'type', 'submit').props.disabled, false, 'review clears the reconnect hold');
  await clientSubmit(form());
  assertEqual(ui.writes.map(write => write.revision), [1], 'the reviewed draft can write once');
  assertEqual(ui.read().value.modelPool.rows.map(row => row.tier), ['think'], 'the reviewed pool persists');
});

await check('L3-13 regression: first pool edit uses the displayed pool, not another field’s draft base', async () => {
  const policy = { ...UI_POLICY_DEFAULTS(), preferHeterogeneousReview: false };
  const baseline = { modelPool: clientPool(clientRoute('fast')), effortPolicy: UI_POLICY_DEFAULTS() };
  const ui = makeClientHarness(okAuth(baseline));
  const state = [];
  const form = () => clientForm(ui, state);
  clientComponent(form(), 'RoleAndEffortFields').props.change('effortPolicy', policy);
  const latest = clientPool(clientRoute('work'));
  ui.receive(okAuth({ ...baseline, modelPool: latest }, 2));
  assertEqual(clientComponent(form(), 'ModelFields').props.settings.modelPool, latest, 'the editor displays the new pool before its first edit');
  const localPool = clientPool(clientRoute('think'));
  clientComponent(form(), 'ModelFields').props.change('modelPool', localPool);
  clientButton(form(), ui.translate('en', 'retain')).props.onClick();
  assertEqual(nodeProp(form(), 'type', 'submit').props.disabled, false, 'review does not report a pool conflict from an unrelated earlier edit');
  await clientSubmit(form());
  assertEqual(ui.writes.map(write => write.revision), [2], 'both changes save against the reviewed revision');
  assertEqual(ui.read().value.modelPool.rows.map(row => row.tier), ['think'], 'the first local pool edit survives');
  assertEqual(ui.read().value.effortPolicy, policy, 'the earlier policy edit survives');
});

await check('L3-13 regression: a remote effort-only revision does not conflict with a local pool edit', async () => {
  const baseline = { modelPool: clientPool(clientRoute('fast')), effortPolicy: UI_POLICY_DEFAULTS() };
  const ui = makeClientHarness(okAuth(baseline));
  const state = [];
  const form = () => clientForm(ui, state);
  const localPool = clientPool(clientRoute('think'));
  const remotePolicy = { ...baseline.effortPolicy, preferHeterogeneousReview: false };
  clientComponent(form(), 'ModelFields').props.change('modelPool', localPool);
  ui.receive(okAuth({ ...baseline, effortPolicy: remotePolicy }, 2));
  clientButton(form(), ui.translate('en', 'retain')).props.onClick();
  assertEqual(nodeProp(form(), 'type', 'submit').props.disabled, false, 'unrelated policy revision does not block saving');
  await clientSubmit(form());
  assertEqual(ui.writes.map(write => write.revision), [2], 'pool writes against the reviewed revision');
  assertEqual(ui.read().value.modelPool.rows.map(row => row.tier), ['think'], 'local pool edit persists');
  assertEqual(ui.read().value.effortPolicy, remotePolicy, 'remote policy edit stays intact');
});

await check('L3-13 regression: removing the pool change resets its base while preserving the policy draft', async () => {
  for (const converged of [false, true]) {
    const effortPolicy = UI_POLICY_DEFAULTS();
    const policyDraft = { ...effortPolicy, preferHeterogeneousReview: false };
    const fast = clientPool(clientRoute('fast'));
    const work = clientPool(clientRoute('work'));
    const ui = makeClientHarness(okAuth({ modelPool: fast, effortPolicy }));
    const state = [];
    const form = () => clientForm(ui, state);
    const editPool = value => clientComponent(form(), 'ModelFields').props.change('modelPool', value);
    const review = () => clientButton(form(), ui.translate('en', 'retain')).props.onClick();
    clientComponent(form(), 'RoleAndEffortFields').props.change('effortPolicy', policyDraft);
    editPool(work);
    if (converged) {
      ui.receive(okAuth({ modelPool: work, effortPolicy }, 2));
      review();
    } else editPool(fast);
    const latest = clientPool(clientRoute('check'));
    ui.receive(okAuth({ modelPool: latest, effortPolicy }, 3));
    assertEqual(clientComponent(form(), 'ModelFields').props.settings.modelPool, latest, 'the removed pool draft no longer overlays the latest pool');
    editPool(clientPool(clientRoute('think')));
    review();
    await clientSubmit(form());
    assertEqual(ui.writes.map(write => write.revision), [3], 'the new pool edit saves against the latest revision');
    assertEqual(ui.read().value.modelPool.rows.map(row => row.tier), ['think'], 'the new pool edit persists');
    assertEqual(ui.read().value.effortPolicy, policyDraft, 'the earlier policy edit persists');
  }
});

await check('行为契约: 损坏的 expertRoles 不静默展开为默认角色，也不触发空引用', () => {
  const logic = loadClientLogic();
  for (const corrupt of [null, 'explicit-table', 7, [], { roles: null }, { roles: 'none' }, { roles: [null] }, { roles: {} }]) {
    // `{ roles: [null] }` is a readable table with a corrupt entry: keep the entry, never replace it with nine defaults.
    if (corrupt && typeof corrupt === 'object' && Array.isArray(corrupt.roles)) {
      assertEqual(logic.rolesCorrupt(corrupt), false, `array table stays readable: ${JSON.stringify(corrupt)}`);
      continue;
    }
    assertEqual(logic.rolesCorrupt(corrupt), true, `corrupt value flagged: ${JSON.stringify(corrupt)}`);
    assertEqual(logic.rolesOf(corrupt), [], `corrupt value must not expand to defaults: ${JSON.stringify(corrupt)}`);
  }
  assertEqual(logic.rolesCorrupt(undefined), false, 'undefined follows defaults');
  assertEqual(logic.rolesOf(undefined).length, 9, 'undefined expands the nine built-ins');
  assertEqual(logic.rolesOf('defaults').length, 9, "'defaults' sentinel expands the nine built-ins");
  assertEqual(logic.rolesCorrupt('defaults'), false, "'defaults' sentinel is readable");
  assertEqual(logic.readSavedExpertRoles('defaults'), 'defaults', 'sentinel is preserved, never converted to an array');
  assertEqual(logic.rolesOf({ roles: [] }), [], 'a legal empty array stays empty');
  assertEqual(logic.rolesCorrupt({ roles: [] }), false, 'a legal empty array is not corruption');
  const shape = logic.roleErrors(null, 0, [null], new Set());
  assertEqual(shape.id, 'roleShapeInvalid', 'null entry is reported, not dereferenced');
  assert(
    /const rolesBad\s*=\s*rolesCorrupt\(settings\.expertRoles\)\s*\|\|\s*roles\.some\(/u.test(clientSource),
    'save() must block saving when expertRoles is corrupt (rolesCorrupt), matching Overview and policyBad',
  );
  assert(
    clientSource.includes("'data-swarm-system-invalid': corrupt ? '' : undefined, tabIndex: corrupt ? -1 : undefined"),
    'rolesCorrupt hint must expose a focusable invalid anchor for save() error focusing',
  );
});

await check('行为契约: 角色校验对齐服务端（控制字符/成对绑定/严格布尔/重复 id）', () => {
  const logic = loadClientLogic();
  const configured = new Set([logic.keyOf({ provider: 'acme', model: 'm-1' })]);
  const validRole = {
    id: 'custom-1', name: 'Custom', description: 'line1\nline2', defaultGroup: 'experts',
    provider: 'acme', model: 'm-1', defaultEffort: 'high', promptTemplate: 'line\n\ttab',
    protected: false, builtIn: false,
  };
  assertEqual(logic.roleErrors(validRole, 0, [validRole], configured), {}, 'a valid custom role passes every rule');
  const builtInRescue = UI_DEFAULT_EXPERT_ROLES().find((role) => role.id === 'rescue');
  assertEqual(logic.roleErrors(builtInRescue, 0, [builtInRescue], configured), {}, 'built-in rescue role is valid');
  const withField = (patch) => ({ ...validRole, ...patch });
  assertEqual(logic.roleErrors(withField({ name: 'bad\u0007name' }), 0, [validRole], configured).name, 'roleNameControl', 'control char in name');
  assertEqual(logic.roleErrors(withField({ description: 'bad\u0007' }), 0, [validRole], configured).description, 'roleDescriptionControl', 'control char in description');
  assertEqual(logic.roleErrors(withField({ promptTemplate: 'bad\u0007' }), 0, [validRole], configured).prompt, 'rolePromptControl', 'control char in prompt');
  assertEqual(logic.roleErrors(withField({ promptTemplate: 'ok\n\t' }), 0, [validRole], configured), {}, 'newline and tab are allowed in prompt');
  assertEqual(logic.roleErrors(withField({ description: 'ok\n' }), 0, [validRole], configured), {}, 'newline is allowed in description');
  assertEqual(logic.roleErrors(withField({ provider: 'acme', model: '' }), 0, [validRole], configured).binding, 'roleBindingPair', 'provider/model must be paired');
  assertEqual(logic.roleErrors(withField({ provider: 'bad\u0007provider' }), 0, [validRole], configured).binding, 'roleBindingInvalid', 'identifiers reject control characters');
  assertEqual(logic.roleIdent.test('bad provider'), true, 'identifier pattern mirrors lib ROLE_IDENT (leading/trailing guarantees, not interior spaces)');
  assertEqual(logic.roleErrors(withField({ provider: 'other', model: 'm-1' }), 0, [validRole], configured).binding, 'roleBindingUnavailable', 'unconfigured pair is unavailable');
  assertEqual(logic.roleErrors(withField({ builtIn: 'yes' }), 0, [validRole], configured).builtIn, 'roleBuiltInInvalid', 'builtIn must be a strict boolean');
  assertEqual(logic.roleErrors(withField({ builtIn: true }), 0, [validRole], configured).id, 'roleBuiltInMismatch', 'builtIn true only for built-in ids');
  assertEqual(logic.roleErrors(withField({ protected: 'true' }), 0, [validRole], configured).protected, 'roleProtectedInvalid', 'protected must be a strict boolean');
  assertEqual(logic.roleErrors(withField({ defaultEffort: 'ultra' }), 0, [validRole], configured).effort, 'roleEffortInvalid', 'only five tiers are valid efforts');
  assertEqual(logic.roleErrors(withField({ defaultGroup: 'other' }), 0, [validRole], configured).group, 'roleGroupInvalid', 'group must be executors or experts');
  assertEqual(logic.roleErrors(withField({ id: 'Bad Id' }), 0, [validRole], configured).id, 'roleIdInvalid', 'id pattern enforced');
  const duplicate = logic.roleErrors(validRole, 1, [validRole, validRole], configured);
  assertEqual(duplicate.id, 'roleIdDuplicate', 'duplicate ids are rejected');
  const reserved = logic.roleErrors(withField({ id: 'rescue' }), 0, [validRole], configured);
  assertEqual(reserved.id, 'roleIdReserved', 'built-in ids are reserved for custom roles');
});

await check('行为契约: 目录标注只在已知模型上判定，五档外的合法目录档位不误标不可用', () => {
  const logic = loadClientLogic();
  const t = (key) => key;
  const catalogEfforts = [
    { id: 'low', name: 'Low', description: '', default: false },
    { id: 'high', name: 'High effort', description: '', default: false },
    { id: 'extreme', name: 'Extreme effort', description: '', default: false },
  ];
  const policy = { protectedEfforts: ['high'], protectRescueRole: true, preferHeterogeneousReview: true };
  const options = logic.tierOptions(policy, true, catalogEfforts, '', t);
  const byValue = Object.fromEntries(options.map((option) => [option.props.value, option]));
  assertEqual(options.map((option) => option.props.value), ['low', 'medium', 'high', 'xhigh', 'max'], 'all five tiers stay listed');
  assertEqual(byValue.low.props.disabled, false, 'listed tier is enabled');
  assertEqual(optionText(byValue.low), 'Low', 'listed tier uses its catalog name');
  assertEqual(byValue.medium.props.disabled, true, 'unlisted tier is flagged');
  assert(optionText(byValue.medium).includes('effortUnsupported'), 'unlisted tier shows the unsupported note');
  assertEqual(optionText(byValue.high), 'High effort · protectedTag', 'protected tier keeps its marker');
  const unknown = logic.tierOptions(policy, false, [], '', t);
  assert(unknown.every((option) => option.props.disabled === false), 'unknown model never marks tiers unavailable');
  // Unlisted saved tier stays selectable and labelled as previous; it is only disabled when another value is shown.
  const savedUnlisted = logic.tierOptions(policy, true, catalogEfforts, 'medium', t).find((option) => option.props.value === 'medium');
  assertEqual(savedUnlisted.props.disabled, false, 'saved unlisted tier stays selectable');
  assert(optionText(savedUnlisted).includes('previousEffort'), 'saved unlisted tier is labelled as previous');
  // A catalog-listed effort outside the five policy tiers remains available, not mislabelled unavailable.
  const listedExtra = logic.extraEffortOption('extreme', true, catalogEfforts, t);
  assertEqual(listedExtra.props.value, 'extreme', 'listed extra tier is offered');
  assertEqual(listedExtra.props.disabled, false, 'listed extra tier is enabled');
  assertEqual(optionText(listedExtra), 'Extreme effort', 'listed extra tier uses its catalog name');
  const unknownExtra = logic.extraEffortOption('extreme', false, [], t);
  assertEqual(unknownExtra.props.disabled, false, 'unknown model keeps saved extra tier selectable');
  const missingExtra = logic.extraEffortOption('vanished', true, catalogEfforts, t);
  assertEqual(missingExtra.props.disabled, true, 'known model without the extra tier disables it');
  assertEqual(logic.extraEffortOption('high', true, catalogEfforts, t), null, 'five-tier values need no extra option');
  assertEqual(logic.extraEffortOption('', true, catalogEfforts, t), null, 'empty effort needs no extra option');
});

await check('行为契约: 空模型集合授权不失败；非空授权写入 allowlist 并开启模型选择', async () => {
  const logic = loadClientLogic();
  let calls = 0;
  const mutate = async () => { calls += 1; return true; };
  const empty = await logic.grantModels([], { readAuthorization: () => okAuth(), mutate });
  assertEqual(empty, true, 'empty model set counts as granted');
  assertEqual(calls, 0, 'empty model set needs no write');
  const malformed = await logic.grantModels([null, { provider: 'acme' }, { model: 'm' }], { readAuthorization: () => okAuth(), mutate });
  assertEqual(malformed, true, 'rows without a complete pair are ignored, not reported as failure');
  assertEqual(calls, 0, 'no write for incomplete rows');

  const written = [];
  const first = await logic.grantModels([{ provider: 'acme', model: 'm-1' }], {
    readAuthorization: () => okAuth({ enabled: false, allowedModels: [] }, 4),
    mutate: async (operations, revision) => { written.push({ operations, revision }); return true; },
  });
  assertEqual(first, true, 'grant succeeds');
  assertEqual(written[0].revision, 4, 'write uses the snapshot revision');
  assertEqual(written[0].operations, [
    { op: 'set', path: ['allowedModels'], value: [{ provider: 'acme', model: 'm-1' }] },
    { op: 'set', path: ['enabled'], value: true },
  ], 'allowlist and model selection are enabled in the same write');

  let redundant = 0;
  const already = await logic.grantModels([{ provider: 'acme', model: 'm-1' }], {
    readAuthorization: () => okAuth({ enabled: true, allowedModels: [{ provider: 'acme', model: 'm-1' }] }),
    mutate: async () => { redundant += 1; return true; },
  });
  assertEqual(already, true, 'already authorized set succeeds');
  assertEqual(redundant, 0, 'no write needed when already allowed and enabled');

  let refused = 0;
  const denial = await logic.grantModels([{ provider: 'acme', model: 'm-1' }], {
    readAuthorization: () => okAuth(),
    mutate: async () => { refused += 1; return false; },
  });
  assertEqual(denial, false, 'a refused write is reported as failure');
  assertEqual(refused, 2, 'a refused write is retried once');

  let retried = 0;
  const recovered = await logic.grantModels([{ provider: 'acme', model: 'm-1' }], {
    readAuthorization: () => okAuth(),
    mutate: async () => { retried += 1; if (retried === 1) throw new Error('stale revision'); return true; },
  });
  assertEqual(recovered, true, 'a stale revision is retried once');
  const readOnly = await logic.grantModels([{ provider: 'acme', model: 'm-1' }], {
    readAuthorization: () => ({ ...okAuth(), writable: false }), mutate,
  });
  assertEqual(readOnly, false, 'a read-only settings store cannot authorize');
  const noWriter = await logic.grantModels([{ provider: 'acme', model: 'm-1' }], { readAuthorization: () => okAuth() });
  assertEqual(noWriter, false, 'missing writer fails only for a non-empty set');
});

await check('行为契约: 异步授权代际护栏阻止旧结果覆盖新反馈', () => {
  const logic = loadClientLogic();
  const guard = logic.makeGrantGuard();
  const first = guard.next();
  assert(guard.isCurrent(first), 'latest ticket is current');
  const second = guard.next();
  assertEqual(guard.isCurrent(first), false, 'an older ticket is stale after a newer request');
  assert(guard.isCurrent(second), 'newest ticket stays current');
  guard.invalidate();
  assertEqual(guard.isCurrent(second), false, 'user action invalidates every in-flight ticket');
  const third = guard.next();
  assert(guard.isCurrent(third), 'a new request after invalidation is current');
});

await check('行为契约: effortPolicy 仅 undefined 补默认，类型错误显式无效', () => {
  const logic = loadClientLogic();
  assertEqual(logic.normalizePolicy(undefined), expectedPolicyDefaults(), 'undefined uses schema defaults plus protectedTiers');
  assertEqual(logic.normalizePolicy({}), expectedPolicyDefaults(), 'missing keys fall back to defaults');
  assertEqual(logic.normalizePolicy({ protectRescueRole: 'true' }), undefined, 'boolean must be strict');
  assertEqual(logic.normalizePolicy({ protectedEfforts: ['low', 'low'] }), undefined, 'duplicate tiers are invalid');
  assertEqual(logic.normalizePolicy({ protectedEfforts: ['bogus'] }), undefined, 'unknown tiers are invalid');
  assertEqual(logic.normalizePolicy({ protectedEfforts: 'low' }), undefined, 'tier list must be an array');
  assertEqual(logic.normalizePolicy({ protectedTiers: ['fast', 'fast'] }), undefined, 'duplicate protected model tiers are invalid');
  assertEqual(logic.normalizePolicy({ protectedTiers: ['bogus'] }), undefined, 'unknown protected model tiers are invalid');
  assertEqual(logic.normalizePolicy({ protectedTiers: 'fast' }), undefined, 'protected model tiers must be an array');
  assertEqual(logic.normalizePolicy({ protectedTiers: [] }).protectedTiers, [], 'an explicit empty protected tier list is preserved');
  assertEqual(logic.normalizePolicy(null), undefined, 'null policy is invalid, not defaulted');
  assertEqual(logic.normalizePolicy({ protectedEfforts: ['low'], protectRescueRole: false, preferHeterogeneousReview: false }), {
    protectedEfforts: ['low'], protectedTiers: [...policyExports.DEFAULT_PROTECTED_TIERS], protectRescueRole: false, preferHeterogeneousReview: false,
  }, 'valid explicit policy is preserved');
  assertEqual(logic.readSavedEffortPolicy(null), expectedPolicyDefaults(), 'display fallback only for rendering');
});

await check('行为契约: 写域重叠检测不误报前缀兄弟目录，父子路径与相等路径报冲突', () => {
  const logic = loadClientLogic();
  assertEqual(logic.writeScopesOverlap('src/a', 'src/ab'), false, 'src/a vs src/ab must not be reported as overlap');
  assertEqual(logic.writeScopesOverlap('src/a', 'src/a/sub'), true, 'ancestor vs descendant overlaps');
  assertEqual(logic.writeScopesOverlap('src/a/sub', 'src/a'), true, 'descendant vs ancestor overlaps');
  assertEqual(logic.writeScopesOverlap('src/a', 'src/a'), true, 'equal paths overlap');
  assertEqual(logic.writeScopesOverlap('$module', '$module'), false, 'placeholder scope params are not filesystem paths');
  const siblings = logic.detectWriteScopeConflicts([
    { slotId: 'a', writeScopes: ['src/a'], blockedBy: [] },
    { slotId: 'b', writeScopes: ['src/ab'], blockedBy: [] },
  ]);
  assertEqual(siblings.length, 0, 'src/a and src/ab concurrent slots do not conflict');
  const parentChild = logic.detectWriteScopeConflicts([
    { slotId: 'a', writeScopes: ['src/a'], blockedBy: [] },
    { slotId: 'b', writeScopes: ['src/a/sub'], blockedBy: [] },
  ]);
  assertEqual(parentChild.length, 1, 'src/a and src/a/sub concurrent slots conflict');
  assertEqual([parentChild[0].slotA, parentChild[0].slotB], ['a', 'b'], 'conflict names both slots');
});

await check('行为契约: 统一模型池重复 routeKey/非法档位/非有限权重 fail-closed，队形卡片损坏不静默套默认', () => {
  const logic = loadClientLogic();
  assertEqual(logic.poolState(undefined).mode, 'legacy', 'undefined stays legacy');
  assertEqual(logic.poolState('legacy').mode, 'legacy', "'legacy' stays legacy");
  const base = { defaultTier: 'work', paidBeforeFallback: false, rows: [{ provider: 'acme', model: 'm-1', tier: 'work' }] };
  const ok = logic.poolState(base);
  assertEqual([ok.mode, ok.valid], ['pool', true], 'a well-formed pool is valid');
  const duplicate = logic.poolState({
    ...base,
    rows: [
      { provider: 'acme', model: 'm-1', tier: 'work' },
      { provider: 'acme', model: 'm-1', tier: 'think' },
    ],
  });
  assertEqual(duplicate.valid, false, 'same routeKey across tiers is invalid');
  assertEqual(duplicate.errors[0].route, 'poolDuplicate', 'duplicate routeKey is reported on the row');
  const badTier = logic.poolState({ ...base, rows: [{ provider: 'acme', model: 'm-1', tier: 'turbo' }] });
  assertEqual(badTier.valid, false, 'unknown tier is invalid');
  assertEqual(badTier.errors[0].tier, 'poolTierInvalid', 'unknown tier is reported');
  const nanCost = logic.poolState({ ...base, rows: [{ provider: 'acme', model: 'm-1', tier: 'work', costWeight: 'NaN' }] });
  assertEqual(nanCost.valid, false, 'non-finite costWeight is invalid');
  assertEqual(nanCost.errors[0].costWeight, 'poolCostInvalid', 'non-finite costWeight is reported');
  const infiniteCost = logic.poolState({ ...base, rows: [{ provider: 'acme', model: 'm-1', tier: 'work', costWeight: Infinity }] });
  assertEqual(infiniteCost.valid, false, 'infinite costWeight is invalid');
  assertEqual(logic.poolState({ defaultTier: 'bogus', rows: [] }).mode, 'corrupt', 'invalid defaultTier is corrupt');
  assertEqual(logic.poolState({ defaultTier: 'work', rows: 'nope' }).mode, 'corrupt', 'non-array rows are corrupt');
  assertEqual(logic.teamCardsOf(undefined).corrupt, false, 'undefined teamCards uses defaults');
  assertEqual(logic.teamCardsOf(undefined).cards.length, 4, 'defaults expose four cards');
  assertEqual(logic.teamCardsOf('defaults').corrupt, false, "'defaults' stays defaults");
  const customEmpty = logic.teamCardsOf({ cards: [] });
  assertEqual([customEmpty.corrupt, customEmpty.custom, customEmpty.cards.length], [false, true, 0], 'an explicit empty card list stays empty');
  assertEqual(logic.teamCardsOf(null).corrupt, true, 'null teamCards is corrupt, not defaults');
  assertEqual(logic.teamCardsOf({ cards: 'x' }).corrupt, true, 'non-array cards is corrupt');
  assertEqual(logic.teamCardsOf(logic.teamCardsOf(undefined).cards).corrupt, true, 'a bare card array is not the config shape');
});

await check('行为契约: client.js 注册左侧栏入口并复用 Editor，同时保留插件设置页入口', () => {
  const registered = [];
  const injectedSlots = [];
  let loadedModule;
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useEffect: () => {},
    useId: () => 'id',
    useRef: (v) => ({ current: v }),
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useSyncExternalStore: (_sub, get) => get(),
  };
  const fakeLoader = { load: (mod) => { loadedModule = mod; } };
  const fn = new Function('window', clientSource);
  fn({ __ModuleLoader__: fakeLoader });
  assert(loadedModule && typeof loadedModule.factory === 'function', 'client.js must register a factory module');
  const plugin = loadedModule.factory((name) => {
    assertEqual(name, 'react', 'client.js may only require react');
    return fakeReact;
  });
  assertEqual(plugin.inject, ['slots', 'locale'], 'inject contract stays unchanged');
  const ctx = {
    effect: (setup) => setup(),
    inject: () => {},
    locale: { register: () => () => {}, t: (key) => (key === 'swarm-system.settings.title' ? '派活设置' : key) },
    slots: {
      inject: (name, cb) => { injectedSlots.push(name); return cb(); },
      register: (meta, component) => { registered.push({ meta, component }); return () => {}; },
    },
  };
  plugin.apply(ctx);
  assertEqual(injectedSlots, ['plugins.bundle.config', 'sidebar.panellist', 'main'], 'all three slots are injected');
  const bundleReg = registered.find((r) => r.meta.name === 'plugins.bundle.config');
  const sidebarReg = registered.find((r) => r.meta.name === 'sidebar.panellist');
  const mainReg = registered.find((r) => r.meta.name === 'main');
  assert(bundleReg && sidebarReg && mainReg, 'bundle, sidebar, and main registrations must all exist');
  assertEqual(sidebarReg.meta.id, 'swarm-system-settings', 'sidebar id matches main key');
  assertEqual(mainReg.meta.key, 'swarm-system-settings', 'main key matches sidebar id');
  assertEqual(sidebarReg.meta.label(), '派活设置', 'sidebar label resolves via locale');
  const icon = sidebarReg.component({ size: 18 });
  assertEqual([icon.type, icon.props.width, icon.props.height], ['svg', 18, 18], 'sidebar icon renders svg at requested size');
  const mainView = mainReg.component({ t: (key) => key });
  assertEqual(mainView.props['data-swarm-system-main-page'], '', 'main panel renders without view=page gate');
  const bundleHidden = bundleReg.component({ t: (key) => key, view: 'card' });
  assertEqual(bundleHidden, null, 'bundle panel still hides non-page views');
});

// ── 输出 ─────────────────────────────────────────────────────────────────────
await check('行为契约: 统一模型池支持同档指针拖拽重排且不干扰其他档位', () => {
  for (const snippet of ['draggable: true', 'onDragStart:', 'onDragOver:', 'onDragLeave:', 'onDrop:', 'onDragEnd:', 'data-swarm-system-dragging', 'data-swarm-system-drag-over', 'const reorderRow =']) {
    assert(clientSource.includes(snippet), `UnifiedPoolFields must include ${snippet}`);
  }
  const start = clientSource.indexOf('const reorderRow = (key, fromTierIndex, toTierIndex) =>');
  assert(start >= 0, 'reorderRow definition missing');
  const body = sliceBraces(clientSource, clientSource.indexOf('{', start));
  let updated = null;
  const rows = [
    { provider: 'p', model: 'w1', tier: 'work' },
    { provider: 'p', model: 't1', tier: 'think' },
    { provider: 'p', model: 'w2', tier: 'work' },
    { provider: 'p', model: 'w3', tier: 'work' },
  ];
  const entriesOf = key => rows.map((row, index) => ({ row, index })).filter(entry => entry.row.tier === key);
  const reorderRow = new Function('entriesOf', 'rows', 'updateRows', `return (key, fromTierIndex, toTierIndex) => ${body}`)(entriesOf, rows, next => { updated = next; });
  reorderRow('work', 2, 0);
  assertEqual(updated.map(row => row.model), ['w3', 't1', 'w1', 'w2'], 'drag within work tier reorders only work slots while leaving think in place');
  updated = null;
  reorderRow('work', 1, 1);
  assertEqual(updated, null, 'no-op drop onto self does not emit an update');
  reorderRow('work', -1, 0);
  assertEqual(updated, null, 'out-of-bounds drag payload is ignored');
});

const failed = results.filter((row) => !row.ok);
process.stdout.write(`${JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2)}\n`);
process.exit(failed.length === 0 ? 0 : 1);
