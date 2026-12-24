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
    'dsh-submodel: config.executor.provider/model 未配置，自动委派不可用；可调用 `configure_submodel` 自动配置或按 README 的「配置」一节手动配置';
  assertEqual(host.logs.error, [expected], 'executor 未配置必须且只记一条 error（并指向自动配置向导）');
});

// ── ② 无 agentPresets 服务：每 agent 一次 warn ────────────────────────────────
await check('干净配置: 无 agentPresets 服务 → 每 agent 一次 warn（文案逐字）', async () => {
  const candidate = rootCandidate();
  const host = makeHost({ nativeDefinition: nativeWithRoute(), presetService: undefined, candidates: [candidate] });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true, executor: CLEAN_EXECUTOR }));
  await sleep(30);
  const expected = 'dsh-submodel: 当前 profile 无 agentPresets 服务，策略不生效';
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
  const expected = 'dsh-submodel: 原生 subagent 未暴露 provider/model，delegate_task 不安装';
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
  const expected = 'dsh-submodel: 本会话未启用官方 subagent 模型选择，策略段不渲染；请在设置中启用 subagent-model-selection';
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

// ── ⑥ 自动配置向导：executor 未配置时 root 可见 configure_submodel ────────────
await check('干净配置: executor 未配置 + 原生 subagent 可见 → 注册 configure_submodel', async () => {
  const candidate = rootCandidate();
  const host = makeHost({
    nativeDefinition: nativeWithRoute(),
    presetService: { composedPreset: () => 'standard' },
    candidates: [candidate],
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true }));
  await sleep(50);
  assert(
    host.registered.includes('configure_submodel'),
    `executor 未配置时顶层必须注册自动配置向导；实际注册: ${host.registered.join(',') || '空'}`,
  );
  assert(host.registered.includes('delegate_task'), 'delegate_task 仍要注册');
});

// ── ⑦ 自动配置向导：executor 已配置时不再注册 ────────────────────────────────
await check('干净配置: executor 已配置 → configure_submodel 不注册', async () => {
  const candidate = rootCandidate();
  const host = makeHost({
    nativeDefinition: nativeWithRoute(),
    presetService: { composedPreset: () => 'standard' },
    candidates: [candidate],
  });
  entry.apply(host.fakeCtx, entry.Config({ enabled: true, executor: CLEAN_EXECUTOR }));
  await sleep(50);
  assert(
    !host.registered.includes('configure_submodel'),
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
  assertEqual(new Function(`return ${policyLiteral}`)(), JSON.parse(JSON.stringify(configExports.EFFORT_POLICY_DEFAULTS)), 'policy defaults must mirror lib/config.js');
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

await check('静态契约: fields 含四字段、P3 UI 组件与焦点恢复逻辑存在', () => {
  const match = /const fields = \[([^\]]*)\]/.exec(clientSource);
  assert(match, 'client.js must define fields');
  const names = match[1].split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  assertEqual(names, ['modelGroups', 'expertRoles', 'effortPolicy', 'watchdog'], 'save patch covers all four fields in order');
  for (const needle of [
    'function EffortPolicyFields', 'function ExpertRolesFields', 'function RoleAndEffortFields', 'function EffortTier',
    'focusAfterRemoveRole', 'data-submodel-role-remove', 'data-submodel-role-add', 'data-submodel-role-edit',
    'data-submodel-invalid', 'aria-disabled', 'protectedTag', 'effortUnsupported', 'protectedEfforts.includes',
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

// ── 输出 ─────────────────────────────────────────────────────────────────────
const failed = results.filter((row) => !row.ok);
process.stdout.write(`${JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2)}\n`);
process.exit(failed.length === 0 ? 0 : 1);
