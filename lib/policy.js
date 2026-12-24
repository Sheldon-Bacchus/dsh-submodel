/**
 * dsh-submodel / policy.js —— 纯函数层：角色与模式判定、统一入口的路由默认值、正文模板与渲染。
 *
 * 这里是**没有副作用、不 import 任何 runtime helper** 的一层，唯一目的就是能被单测直接喂输入、
 * 断言输出。宿主对象（tool 定义、Service、fiber）一律不进这个文件——否则纯函数测试就得先造
 * 一整套假 Host，测试本身会变成对 mock 的测试。
 *
 * 两条正交的判定（不要合并，它们回答不同的问题）：
 *
 * 1. **模式（mode）**：由「本次请求的路由是否属于经济路由」决定（见 `isEconomyRoute`）。
 *    主模型就是配置的执行路由 → 走 `economize`（自己干日常，委派继承自己）；
 *    否则走 `boss`（强主脑理解/判断/写作，可验证的执行块默认派执行路由）。
 *    经济路由的来源：① 与 `cfg.executor` 完全相同的 provider+model；② 命中 `cfg.economyRoutes`
 *    列表；③ 未配置 `economyRoutes` 时保留旧规则「模型 ID 以 `flash` 结尾」作兼容。
 *    **不看显示名或价格**（宿主元数据没有价格字段），只看路由与配置的显式匹配。
 *
 * 2. **角色（role）**：`root` 还是 `child`，由 `agent.session.header` 的 `origin`/`delegationDepth`
 *    判定，`agent.options.subagentDepth` 兜底（与宿主 `delegationDepthOf` 同口径）。
 *    子代是执行/专家角色，**不再**按主脑模式切换策略；子代永远禁止再委派。
 *
 * 为什么两个时点分别用不同来源（别改成"都用同一个"）：
 * - **提示词阶段**用 `assembly.variables.provider/model`——它描述"GUI 即将发起的这笔请求"，
 *   首轮和刚换模都能立刻对齐；
 * - **执行阶段**用"最新已接受的 request header config"——它描述"正在发起这笔工具调用的主脑"，
 *   不会读到 GUI 里那个还没提交的 pending 选择。
 * 用错任一个都会在"刚换模但还没发请求"的窗口里判错模式。
 *
 * **正文与路由解耦**：本文件内置的模板里**不得出现任何具体 provider/model 名**。执行路由与
 * 专家路由只经 `{{executorRoute}}` / `{{expertRoutes}}` 占位符注入（见 renderTemplate），
 * 这样同一份代码既能在任意用户的模型体系下工作，也不会把某个部署的私有路由泄进公版正文。
 *
 * @module dsh-submodel/policy
 */

/** 模式取值：Flash 主脑（低成本主脑＋专家）/ 非 Flash 主脑（强主脑＋执行路由）。 */
export const MODE_ECONOMIZE = 'economize';
export const MODE_BOSS = 'boss';

/** 统一委派入口的工具名（唯一顶层注册）。 */
export const DELEGATE_TOOL_NAME = 'delegate_task';

/** 本模块全局注册的唯一提示词段名。 */
export const ROUTING_SECTION = 'tool:model-routing';

/** 段顺序：紧接 SECTION_ORDERS.TOOL_SUBAGENT（2800）、TOOL_REPORT（2900）之前。 */
export const ROUTING_ORDER = 2850;

/** 递归限制要隐去的工具面（子代硬边界）。 */
export const CHILD_FORBIDDEN_TOOLS = Object.freeze([
  DELEGATE_TOOL_NAME,
  'subagent',
  'subagent_fork',
  'workflow',
  'spawn_teammate',
]);

/**
 * 旧规则（legacy 兼容）：模型 ID 以 `flash` 结尾即视作经济路由。
 * 只在 `cfg.economyRoutes` 为空时参与判定（见 `isEconomyRoute`）。
 * 大小写不敏感、必须是**后缀**（`flash-lite` 不算），空值/非字符串不算。
 * @param model - 模型 ID（可能来自 GUI 选择、header、或 undefined）。
 * @returns 是否命中旧 Flash 后缀规则。
 */
export function isFlashModel(model) {
  return typeof model === 'string' && model.toLowerCase().endsWith('flash');
}

/**
 * 稳定的路由身份键：`provider\0model`，用于去重与比较。
 * @param route - `{provider, model}`（字段可为空）。
 * @returns 字符串键。
 */
export function routeKey(route) {
  return `${route?.provider ?? ''}\0${route?.model ?? ''}`;
}

/**
 * 判定一条路由是否属于「经济路由」（economize 模式）。
 *
 * 顺序：
 * 1. 与 `cfg.executor` 的 provider+model 完全相等 → 是；
 * 2. 命中 `cfg.economyRoutes`：双方 provider 都非空时两者都比，任一方为空时只比 model → 是；
 * 3. `cfg.economyRoutes` 为空时回退旧规则：模型 ID 以 `flash` 结尾 → 是；
 * 4. 否则不是。
 *
 * @param route - 待判定的 `{provider, model}`；model 缺失/空时返回 false。
 * @param cfg - 运行期配置（至少含 `executor` / `economyRoutes`）。
 * @returns 是否为经济路由。
 */
export function isEconomyRoute(route, cfg) {
  if (!route || typeof route.model !== 'string' || route.model === '') return false;
  const executor = cfg?.executor;
  if (executor?.provider && executor?.model && executor.provider === route.provider && executor.model === route.model) {
    return true;
  }
  if (cfg?.modelGroups?.executors?.some(model => routeKey(model) === routeKey(route))) return true;
  const economyRoutes = Array.isArray(cfg?.economyRoutes) ? cfg.economyRoutes : [];
  if (
    economyRoutes.some(
      (row) =>
        row !== null &&
        typeof row === 'object' &&
        row.model === route.model &&
        (row.provider === '' || row.provider === undefined || route.provider === '' || row.provider === route.provider),
    )
  ) {
    return true;
  }
  return economyRoutes.length === 0 && isFlashModel(route.model);
}

/**
 * 由本次请求的路由判定本次顶层模式。
 * @param route - `{provider, model}`（来自 assembly 变量或 request header config）。
 * @param cfg - 运行期配置（至少含 `executor` / `economyRoutes`）。
 * @returns {MODE_ECONOMIZE} 或 {MODE_BOSS}。
 */
export function modeForRoute(route, cfg) {
  return isEconomyRoute(route, cfg) ? MODE_ECONOMIZE : MODE_BOSS;
}

/**
 * 判定调用者角色。**子代**的判据（按优先级）：`session.header.origin === 'subagent'`、
 * `session.header.delegationDepth > 0`、`options.subagentDepth > 0`（冷恢复兜底）。
 * 刻意不用 `parentSession`（普通用户 fork 也带 parentSession，那不是子代）；
 * `session` 缺失时只用 options 判据，不抛。
 * @param agent - live agent（含 `session.header` 与 `options`），可为 undefined。
 * @returns {'child'|'root'}。
 */
export function roleOf(agent) {
  const header = agent?.session?.header;
  if (header !== undefined && header !== null) {
    if (header.origin === 'subagent') return 'child';
    const depth = header.delegationDepth;
    if (typeof depth === 'number' && Number.isFinite(depth) && depth > 0) return 'child';
  }
  const optionDepth = agent?.options?.subagentDepth;
  if (typeof optionDepth === 'number' && Number.isFinite(optionDepth) && optionDepth > 0) return 'child';
  return 'root';
}

/**
 * 从 execution context 判定角色。`exec.agent` 是唯一权威来源：
 * 它必须存在且是 live Agent（有 session.requestHeader）。
 *
 * `header` 在这里取的是 `session.requestHeader()`（执行期 header，含 `config`）；
 * 角色判定本身走 `roleOf(agent)`——它读 `session.header`（durable header），
 * 两者不是同一份数据，别合并。
 *
 * @param exec - 工具执行输入（含 agent）。
 * @returns {{ok: true, role: 'root'|'child', header: object|undefined, agent: object}}
 *          或 `{ok: false, reason: string}`。
 */
export function resolveCallerRole(exec) {
  const agent = exec?.agent;
  if (agent === undefined || agent === null) {
    return { ok: false, reason: 'delegate_task requires a calling agent (exec.agent was undefined)' };
  }
  if (typeof agent.session?.requestHeader !== 'function') {
    return { ok: false, reason: 'delegate_task requires a live Agent with a session header (exec.agent looked stale)' };
  }
  const header = agent.session.requestHeader();
  const role = roleOf(agent);
  return { ok: true, role, header, agent };
}

/**
 * 显式路由的成对性校验。**只给一个必须立即失败**，绝不偷偷补另一个（那会让"我只想换模型"
 * 变成"换到某条我从没授权的渠道"）。
 * @param args - 工具入参（含可选 provider/model/reasoning_effort）。
 * @returns `{kind:'none'}` / `{kind:'pair', provider, model}` / `{kind:'invalid', reason}`。
 */
export function classifyExplicitRoute(args) {
  const provider = args?.provider;
  const model = args?.model;
  const hasProvider = provider !== undefined && provider !== null && provider !== '';
  const hasModel = model !== undefined && model !== null && model !== '';
  if (hasProvider && hasModel) {
    return { kind: 'pair', provider: String(provider), model: String(model) };
  }
  if (hasProvider || hasModel) {
    const given = hasProvider ? `provider "${String(provider)}"` : `model "${String(model)}"`;
    const missing = hasProvider ? 'model' : 'provider';
    return {
      kind: 'invalid',
      reason: `delegate_task received ${given} without ${missing}: an explicit child route must name provider AND model together`,
    };
  }
  return { kind: 'none' };
}

/**
 * 在两组里找 pair 所在行的默认档位。重合 pair 时专家优先（与 tier 判定同口径）。
 * 未配置（空串/缺省）返回 undefined，表示交给模型自身默认。
 */
function configuredRowEffort(groups, route) {
  if (!groups) return undefined;
  const search = (rows) => (Array.isArray(rows) ? rows : []).find(
    (row) => row && row.provider === route.provider && row.model === route.model,
  );
  const row = search(groups.experts) ?? search(groups.executors);
  return typeof row?.reasoningEffort === 'string' && row.reasoningEffort !== '' ? row.reasoningEffort : undefined;
}

/**
 * 收集「用户配置过」的路由键（允许集合）。键复用 `routeKey()`，不另造序列化。
 *
 * 允许集合＝两组派活列表；legacy 配置下＝`executor` + `experts`；**另加 `fallbacks[].alternatives`**——
 * 看护（watchdog）会用它显式改派，那条路径同样经过 guard，不把旧备选纳入会误杀。
 *
 * `economyRoutes` **不纳入**：它回答的是「本次主请求算不算 Flash 模式」，不是「哪些模型可以被点名」
 * （见 `isEconomyRoute`）。把它当派活列表会让「便宜路由」悄悄变成可派活目标。
 *
 * @param policy - 运行期配置快照（含 `modelGroups` / `executor` / `experts` / `fallbacks`）。
 * @returns {Set<string>} 允许点名的路由键集合。
 */
export function configuredRouteKeys({ modelGroups, executor, experts, fallbacks } = {}) {
  const keys = new Set();
  const add = (row) => { if (row?.provider && row?.model) keys.add(routeKey(row)); };
  // modelGroups 只有「对象且两组都是数组」才算生效；schema 里可能是字符串 'legacy'。
  const grouped = modelGroups && typeof modelGroups === 'object' && !Array.isArray(modelGroups)
    && Array.isArray(modelGroups.executors) && Array.isArray(modelGroups.experts);
  if (grouped) {
    for (const row of modelGroups.executors) add(row);
    for (const row of modelGroups.experts) add(row);
  } else {
    add(executor);
    for (const row of experts ?? []) add(row);
  }
  for (const entry of fallbacks ?? []) for (const row of entry?.alternatives ?? []) add(row);
  return keys;
}

/**
 * 判定一条显式路由是否落在用户配置的派活列表内（硬门禁的唯一判据）。
 * 缺 provider 或 model 时返回 false：不完整的路由由各自的成对性校验先行拒绝。
 *
 * @param route - `{provider, model}`。
 * @param policy - 运行期配置快照。
 * @returns 是否允许点名。
 */
export function routeInConfiguration(route, policy) {
  if (!route?.provider || !route?.model) return false;
  return configuredRouteKeys(policy).has(routeKey(route));
}

// ── 专家角色与 5 档强度（纯策略层）─────────────────────────────────────────────

const ROLE_ID = /^[a-z][a-z0-9_-]{0,31}$/;
const REVIEW_ROLE_IDS = new Set(['planner', 'integrator', 'reviewer']);
const DEFAULT_PROTECTED_EFFORTS = ['max'];

function asGroups(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Array.isArray(value.executors) && Array.isArray(value.experts) ? value : undefined;
}

function isConfiguredRow(row) {
  return row !== null && typeof row === 'object'
    && typeof row.provider === 'string' && row.provider !== ''
    && typeof row.model === 'string' && row.model !== '';
}

function rolePair(row) {
  return { provider: row.provider, model: row.model };
}

/**
 * 按角色 id 解析角色规格。无角色（undefined/null/''）不报错；格式错误、角色表损坏或未知/模糊输入
 * 一律 fail-closed，返回带 `activationCount:0` 的结构化结果，绝不降级或替用户换档。
 */
export function resolveRoleSpec(roleId, snapshot) {
  if (roleId === undefined || roleId === null || roleId === '') return { ok: true, hit: false };
  const roles = snapshot?.expertRoles;
  if (!Array.isArray(roles)) {
    return { ok: false, code: 'roles_invalid', reason: 'role_table_invalid', fields: ['role'], choices: [], activationCount: 0 };
  }
  const choices = roles.filter(role => role && typeof role.id === 'string').map(role => role.id);
  if (typeof roleId !== 'string' || !ROLE_ID.test(roleId)) {
    return { ok: false, code: 'role_invalid', reason: 'role_format', fields: ['role'], choices, activationCount: 0 };
  }
  const role = roles.find(entry => entry && entry.id === roleId);
  if (!role) {
    return { ok: false, code: 'CLARIFICATION_REQUIRED', reason: 'role_unknown', fields: ['role'], choices, activationCount: 0 };
  }
  return { ok: true, hit: true, role };
}

function executeAnchor(groups, opts, availability, nowMs) {
  if (isConfiguredRow(opts.executeRoute)) return rolePair(opts.executeRoute);
  if (groups) {
    const rows = groups.executors.filter(isConfiguredRow);
    const row = rows.length > 0 ? firstAvailableRow(rows, availability, nowMs) : undefined;
    if (isConfiguredRow(row)) return rolePair(row);
  }
  if (isConfiguredRow(opts.executor)) return rolePair(opts.executor);
  return undefined;
}

/**
 * 角色路由解析：显式 pair > 角色绑定 > 角色 defaultGroup 组内首选（verified→fallback 分层）；
 * 审阅角色（planner/integrator/reviewer）在偏好开启时做异构分离。不改写调用方入参。
 */
export function resolveRoleRoute(role, args, snapshot = {}) {
  const opts = snapshot ?? {};
  const explicit = classifyExplicitRoute(args);
  if (explicit.kind === 'invalid') return { ok: false, code: 'route_invalid', reason: explicit.reason };
  const groups = asGroups(opts.modelGroups);
  const policyView = {
    modelGroups: groups,
    executor: opts.executor,
    experts: Array.isArray(opts.experts) ? opts.experts : [],
    fallbacks: Array.isArray(opts.fallbacks) ? opts.fallbacks : [],
  };
  const review = REVIEW_ROLE_IDS.has(role.id);
  const prefer = opts.effortPolicy?.preferHeterogeneousReview !== false;
  const override = () => (review
    ? { heterogeneousReview: false, heterogeneousReason: prefer ? 'explicit_override' : 'disabled' }
    : {});
  if (explicit.kind === 'pair') {
    const pair = { provider: explicit.provider, model: explicit.model };
    if (!routeInConfiguration(pair, policyView)) {
      return { ok: false, code: 'route_not_configured', reason: 'explicit route for a role hit is outside the configured delegation list' };
    }
    return { ok: true, route: pair, routeSource: 'explicit', applied: 'explicit', ...override() };
  }
  if (typeof role.provider === 'string' && role.provider !== '' && typeof role.model === 'string' && role.model !== '') {
    const pair = { provider: role.provider, model: role.model };
    if (!routeInConfiguration(pair, policyView)) {
      return { ok: false, code: 'route_not_configured', reason: `role "${role.id}" is bound to a route outside the configured delegation list` };
    }
    return { ok: true, route: pair, routeSource: 'role', applied: 'role', ...override() };
  }
  const group = role.defaultGroup === 'executors' ? 'executors' : 'experts';
  const rows = (groups ? groups[group]
    : (group === 'executors' ? [opts.executor] : (Array.isArray(opts.experts) ? opts.experts : []))).filter(isConfiguredRow);
  if (rows.length === 0) {
    return { ok: false, code: 'role_route_missing', reason: `role "${role.id}" has no configured model in its default group` };
  }
  const first = firstAvailableRow(rows, opts.availability, opts.nowMs) ?? rows[0];
  if (!review || !prefer) {
    const diag = review ? { heterogeneousReview: false, heterogeneousReason: 'disabled' } : {};
    return { ok: true, route: rolePair(first), routeSource: 'group', applied: 'group', ...diag };
  }
  const filtered = filterCandidatesByAvailability(rows, opts.availability, { nowMs: opts.nowMs });
  const base = filtered.verified.length > 0 ? filtered.verified : filtered.fallback.length > 0 ? filtered.fallback : rows;
  const requestedEffort = typeof role.defaultEffort === 'string' && role.defaultEffort !== '' ? role.defaultEffort : undefined;
  const eligible = base.filter(row => !checkProtection({
    role, requestedEffort, modelEffort: configuredRowEffort(groups, row), effortPolicy: opts.effortPolicy, allowProtected: false,
  }).effectiveProtected);
  const fallback = eligible[0] ?? base[0] ?? first;
  if (eligible.length < 2) {
    return { ok: true, route: rolePair(fallback), routeSource: 'group', applied: 'group', heterogeneousReview: false, heterogeneousReason: 'single_candidate' };
  }
  const anchor = executeAnchor(groups, opts, opts.availability, opts.nowMs);
  if (!anchor) {
    return { ok: true, route: rolePair(fallback), routeSource: 'group', applied: 'group', heterogeneousReview: false, heterogeneousReason: 'no_execute_anchor' };
  }
  const distinct = eligible.find(row => routeKey(row) !== routeKey(anchor));
  if (!distinct) {
    return { ok: true, route: rolePair(fallback), routeSource: 'group', applied: 'group', heterogeneousReview: false, heterogeneousReason: 'no_distinct_candidate' };
  }
  return {
    ok: true, route: rolePair(distinct), routeSource: 'group', applied: 'group',
    heterogeneousReview: true, executeAnchor: `${anchor.provider}:${anchor.model}`,
  };
}

/**
 * 确定性 5 档优先级：显式档（先剥离填空标记）> 角色 defaultEffort > modelGroups 行档
 * > legacy 自动补出的 executor 档 > 模型默认（不写键）。
 */
export function resolveEffortTier({ args, role, route, groups, legacyExecutor, legacyAutoPair } = {}) {
  const explicit = args?.reasoning_effort;
  if (typeof explicit === 'string' && explicit.trim() !== '' && !isEffortMarker(explicit)) {
    return { effort: explicit, source: 'explicit' };
  }
  if (role && typeof role.defaultEffort === 'string' && role.defaultEffort !== '') {
    return { effort: role.defaultEffort, source: 'role' };
  }
  const configured = route ? configuredRowEffort(groups, route) : undefined;
  if (configured !== undefined) return { effort: configured, source: 'row' };
  if (legacyAutoPair && (!groups || groups === 'legacy')) {
    const legacy = legacyExecutor?.reasoningEffort === undefined ? 'max' : legacyExecutor.reasoningEffort;
    if (typeof legacy === 'string' && legacy !== '') return { effort: legacy, source: 'legacy-executor' };
  }
  return { effort: undefined, source: 'model-default' };
}

/**
 * 三轴最严保护：`effectiveProtected = modelProtected || roleProtected || effortProtected`。
 * `allowProtected` 仅严格布尔 true 才在首派放行；策略缺失/畸形一律 fail-closed。
 * 显式请求受保护档位本身只产生 `protected_effort`，不等于授权。
 */
export function checkProtection({ role, requestedEffort, modelEffort, effortPolicy, allowProtected = false } = {}) {
  const validPolicy = effortPolicy !== null && typeof effortPolicy === 'object'
    && !Array.isArray(effortPolicy) && Array.isArray(effortPolicy.protectedEfforts);
  if (!validPolicy) {
    return {
      ok: false, protected: true, effectiveProtected: true, reasons: ['policy_invalid'], released: false,
      axes: { modelProtected: true, roleProtected: true, effortProtected: true },
    };
  }
  const tiers = effortPolicy.protectedEfforts;
  const modelProtected = typeof modelEffort === 'string' && modelEffort !== '' && tiers.includes(modelEffort);
  const roleFlagProtected = role?.protected === true;
  const rescueRole = role?.id === 'rescue' && effortPolicy.protectRescueRole !== false;
  const roleProtected = roleFlagProtected || rescueRole;
  const effortProtected = typeof requestedEffort === 'string' && requestedEffort !== ''
    && tiers.includes(requestedEffort);
  const reasons = [];
  if (modelProtected) reasons.push('model_protected');
  if (roleFlagProtected) reasons.push('role_protected');
  if (rescueRole) reasons.push('rescue_role');
  if (effortProtected) reasons.push('protected_effort');
  const effectiveProtected = modelProtected || roleProtected || effortProtected;
  const axes = { modelProtected, roleProtected, effortProtected };
  if (!effectiveProtected) {
    return { ok: true, protected: false, effectiveProtected: false, reasons: [], released: false, axes };
  }
  const released = allowProtected === true;
  return { ok: released, protected: true, effectiveProtected: true, reasons, released, axes };
}

/** 改派档位：角色 defaultEffort 优先于目标行档；否则省略（不继承原显式档位）。 */
export function resolveRetryEffort({ role, candidateRowEffort } = {}) {
  if (role && typeof role.defaultEffort === 'string' && role.defaultEffort !== '') {
    return { effort: role.defaultEffort, source: 'role' };
  }
  if (typeof candidateRowEffort === 'string' && candidateRowEffort !== '') {
    return { effort: candidateRowEffort, source: 'row' };
  }
  return { effort: undefined, source: 'model-default' };
}

/**
 * 推理档位的“填空”标记。模型看到目录里写 `max (default)`，常把 `(default)` 或 `default`
 * 当成档位 id 传回来；它不是任何渠道声明的档位，原样转给宿主只会被拒。
 * 这类值一律按“没点名档位”处理（用模型默认 / 配置的默认档）。
 */
const EFFORT_MARKERS = new Set(['default', '(default)', 'model-default', 'model default', 'modeldefault', '默认', '模型默认']);

function isEffortMarker(value) {
  return typeof value === 'string' && EFFORT_MARKERS.has(value.trim().toLowerCase());
}

/**
 * 计算这次委派的最终子代参数。
 *
 * 规则（四类分支都要覆盖）：
 * - **完整显式 pair**：pair 原样保留；保存了两组列表且该模型配置了默认档位、调用又没点名时补上，
 *   调用点名档位优先，未配置不动（交给原生规则决定继承兼容 effort 或清掉不兼容的）；
 * - **只给一个**：失败（见 classifyExplicitRoute）；
 * - **无显式路由 + economize 模式**：不补任何 provider/model（子代继承当前经济路由）；
 * - **无显式路由 + boss 模式**：补配置的 executor pair；未给 reasoning_effort 时补 max，
 *   给了就保留——max 仅作缺省，不覆盖调用方已指定的档位。
 *
 * 专家路由完全由配置决定：本函数不认识任何具体 provider/model 名，也不做"某条路由只能兜底"
 * 之类的硬编码特判（那会把某个部署的私有约定写进公版代码）。
 *
 * @param args - 原始工具入参（**只读，不修改**）。
 * @param mode - modeForRoute 的结果。
 * @param executor - 配置的 `{provider, model, reasoningEffort}`。
 * @param modelGroups - 保存的两组有序列表；未保存时为 undefined，显式 pair 不补档位。
 * @returns `{ok:true, args: newArgs, applied: 'explicit'|'executor'|'inherit'}` 或 `{ok:false, reason}`。
 */
export function resolveDelegationArgs(args, mode, executor, modelGroups, options = {}) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const route = classifyExplicitRoute(args);
  if (route.kind === 'invalid') return { ok: false, reason: route.reason };
  // 派生新对象：原 exec/arguments 由 tools runtime 冻结，改不得。
  const next = { ...args };
  delete next.role;
  delete next.allow_protected;
  if (isEffortMarker(next.reasoning_effort)) delete next.reasoning_effort;
  const groups = asGroups(modelGroups);

  let role;
  if (args?.role !== undefined && args?.role !== null && args?.role !== '') {
    const spec = resolveRoleSpec(args.role, { expertRoles: opts.expertRoles === undefined ? null : opts.expertRoles });
    if (!spec.ok) return { ...spec };
    role = spec.hit ? spec.role : undefined;
  }

  let routeInfo;
  if (role) {
    routeInfo = resolveRoleRoute(role, args, {
      modelGroups: groups,
      executor,
      experts: opts.legacyExperts,
      fallbacks: opts.fallbacks,
      effortPolicy: opts.effortPolicy,
      availability: opts.availability,
      nowMs: opts.nowMs,
      executeRoute: opts.executeRoute,
    });
    if (!routeInfo.ok) return routeInfo;
  } else if (route.kind === 'pair') {
    routeInfo = { ok: true, route: { provider: route.provider, model: route.model }, routeSource: 'explicit', applied: 'explicit' };
  } else if (mode !== MODE_BOSS) {
    routeInfo = { ok: true, route: undefined, applied: 'inherit' };
  } else {
    if (executor === undefined || executor === null || !executor.provider || !executor.model) {
      return { ok: false, reason: 'boss-mode delegation has no configured executor route (config.executor.provider/model is required)' };
    }
    routeInfo = {
      ok: true,
      route: { provider: executor.provider, model: executor.model },
      routeSource: groups ? 'group' : 'legacy',
      applied: 'executor',
    };
  }

  const pair = routeInfo.route;
  const legacyAutoPair = !groups && (routeInfo.routeSource === 'legacy'
    || (routeInfo.routeSource === 'group' && role?.defaultGroup === 'executors'));
  const tier = resolveEffortTier({
    args: next, role, route: pair, groups, legacyExecutor: executor, legacyAutoPair,
  });
  if (tier.effort !== undefined) next.reasoning_effort = tier.effort;
  else delete next.reasoning_effort;
  if (pair) {
    next.provider = pair.provider;
    next.model = pair.model;
  }

  if (opts.catalog !== null && typeof opts.catalog === 'object' && pair) {
    try {
      if (typeof opts.catalog.has === 'function' && opts.catalog.has(pair) === false) {
        return { ok: false, code: 'model_unavailable', reason: 'target model is not in the host catalog' };
      }
      const supported = typeof opts.catalog.supportedEfforts === 'function' ? opts.catalog.supportedEfforts(pair) : undefined;
      if (Array.isArray(supported) && typeof next.reasoning_effort === 'string' && next.reasoning_effort !== ''
        && !supported.includes(next.reasoning_effort)) {
        return { ok: false, code: 'effort_unsupported', reason: `target model does not support reasoning effort "${next.reasoning_effort}"` };
      }
    } catch { /* 目录不可读时不猜测，交由宿主校验兜底 */ }
  }

  const explicitEffort = typeof args?.reasoning_effort === 'string' && args.reasoning_effort.trim() !== ''
    && !isEffortMarker(args.reasoning_effort) ? args.reasoning_effort : undefined;
  const roleDefault = role && typeof role.defaultEffort === 'string' && role.defaultEffort !== '' ? role.defaultEffort : undefined;
  const requestedEffort = explicitEffort ?? roleDefault;
  const protection = role || opts.effortPolicy !== undefined
    ? checkProtection({
      role, requestedEffort, modelEffort: pair ? configuredRowEffort(groups, pair) : undefined,
      effortPolicy: opts.effortPolicy, allowProtected: args?.allow_protected === true,
    })
    : undefined;

  const out = { ok: true, args: next, applied: routeInfo.applied };
  if (routeInfo.routeSource !== undefined) out.routeSource = routeInfo.routeSource;
  out.effortSource = tier.source;
  if (role) {
    out.role = role.id;
    out.roleHit = true;
  }
  if (pair) out.route = `${pair.provider}:${pair.model}`;
  out.requestedEffort = requestedEffort;
  out.appliedEffort = tier.effort;
  if (routeInfo.heterogeneousReview !== undefined) {
    out.heterogeneousReview = routeInfo.heterogeneousReview;
    if (routeInfo.heterogeneousReason !== undefined) out.heterogeneousReason = routeInfo.heterogeneousReason;
    if (routeInfo.executeAnchor !== undefined) out.executeAnchor = routeInfo.executeAnchor;
  }
  if (protection) {
    out.protection = protection;
    out.protected = protection.effectiveProtected;
    out.effectiveProtected = protection.effectiveProtected;
    out.released = protection.released;
    out.reasons = protection.reasons;
  }
  if (opts.revision !== undefined) out.revision = opts.revision;
  return out;
}

// ── 子代显示名 ────────────────────────────────────────────────────────────────

/** 原生 `subagent` 的 name 约束（实测原文）：1–32 位、小写字母/数字/连字符、字母开头、不得为 `lead`。 */
const CHILD_NAME_MAX = 32;
const CHILD_NAME_ILLEGAL = /[^a-z0-9-]+/gu;

function namePart(value) {
  return String(value).toLowerCase().replace(CHILD_NAME_ILLEGAL, '-').replace(/^-+|-+$/gu, '');
}

/** provider 的短形式：`opencode-go2` → `go2`；已经是单段时原样返回。 */
function shortProvider(provider) {
  const parts = provider.split('-').filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : provider;
}

/**
 * 计算子代的显示名：**模型 + 渠道**，例如 `deepseek-v4-1-flash-opencode-go2`。
 *
 * 为什么是这个名字：子代理列表的灰色小字只显示 `name`，标题显示的是任务描述。
 * 名字里没有模型时，用户看不出是哪个模型在干活；把模型和渠道放进名字，等于让列表自己说明路由。
 * 调用方给的名字不再参与——标题已经说明了这次在干什么，名字留给「模型 + 渠道」信息量更大。
 *
 * 长度约束：宿主硬限 1–32 位、只能小写字母/数字/连字符（实测：中文、空格、括号都会被拒）。
 * 放不下时依次让位：① 模型全名 + 渠道全名；② 模型全名 + 渠道末段（`opencode-go2` → `go2`）；
 * ③ 截短模型名 + 渠道末段。取下一个空号（`attempt` 递增）时末尾追加 `-1`、`-2`，再按同样规则让位。
 *
 * @param input - `{ provider, model, attempt }`：子代实际路由与重试序号（0 = 首次）。
 * @returns 满足宿主 name 约束的字符串。
 */
export function childDisplayName({ provider, model, attempt = 0 } = {}) {
  const channel = namePart(provider ?? '');
  const modelName = namePart(model ?? '');
  let suffix = attempt > 0 ? `-${attempt}` : '';
  const room = CHILD_NAME_MAX - suffix.length;
  const fits = (candidate) => candidate.length <= room;

  let core;
  if (modelName !== '' && channel !== '') {
    const full = `${modelName}-${channel}`;
    const short = `${modelName}-${shortProvider(channel)}`;
    if (fits(full)) core = full;
    else if (fits(short)) core = short;
    else {
      const channelTail = shortProvider(channel);
      const keep = Math.max(1, room - channelTail.length - 1);
      core = `${modelName.slice(0, keep)}-${channelTail}`;
    }
  } else if (modelName !== '') core = modelName.slice(0, room);
  else if (channel !== '') core = channel.slice(0, room);
  else {
    // 连路由都拿不到时用递增序号兜底，序号本身已经区分了不同的子代，不必再追加重试尾号。
    core = `agent-${Math.max(1, attempt + 1)}`;
    suffix = '';
  }

  if (!/^[a-z]/u.test(core)) core = `m-${core}`.slice(0, room);
  // `lead` 是根代理保留名，任何撞上它的形状都要挪开。
  if (core === 'lead') core = 'agent-lead';
  return `${core.slice(0, room)}${suffix}`;
}

/**
 * 在已占用的名字之外，取一个能用的子代名字。
 *
 * 为什么需要它：宿主只按名字判重（同一父会话下不得重名），而 `childDisplayName` 的结果只由路由决定。
 * 同一个「渠道 + 模型」连派 4 个子代时，基础名和 `-1`、`-2` 都已经用过，宿主会一直拒绝——
 * 那之后的委派在这条会话里就永久失败，调用方只能绕开插件。所以派活前先读一遍已占用的名字，直接取空号。
 *
 * @param input - `{ provider, model, taken, limit }`：子代路由、已占用的名字、最多试几个号（默认按占用规模推算）。
 * @returns 第一个不在 `taken` 里的合法名字；全被占用时返回按上限算出的名字，交宿主裁决。
 */
export function freeChildName({ provider, model, taken, limit } = {}) {
  const used = taken instanceof Set ? taken : new Set(Array.isArray(taken) ? taken : []);
  // 占用集里最多有 `used.size` 个属于本路由家族，所以扫 `used.size + 1` 个号必然能撞见一个空号。
  const stop = Number.isInteger(limit) && limit > 0 ? limit : used.size + 1;
  for (let attempt = 0; attempt < stop; attempt += 1) {
    const candidate = childDisplayName({ provider, model, attempt });
    if (!used.has(candidate)) return candidate;
  }
  return childDisplayName({ provider, model, attempt: stop });
}

// ── 正文模板与渲染 ────────────────────────────────────────────────────────────

/** 顶层 Flash（economize）：主脑自己干日常，委派继承自己，只在瓶颈时显式点名专家。 */
const ECONOMIZE_TEMPLATE = `## 模型路由：Flash 主脑（主脑自己干，瓶颈才升级）

当前主模型是 Flash 档。默认路径＝**你自己完成**：事实性查证、读写代码、跑命令与测试、检索汇总、拆解编排，以及把可并行的取证/执行子任务交给 \`delegate_task\`（**不传 provider/model**，子代继承当前 Flash 路由，省 token）。这些任务不要动用专家模型。

只有下面两种情况才升级；需要升级时再按领域**显式**选模型：
1. 问题本身属于**复杂代码/逻辑判断**——跨模块契约、状态机、并发与时序、不可逆数据变更、多方案权衡，且你自己无法自证；
2. 任务本身超出你的执行上限（反复失败、需要更强推理才能推进）。

{{economyChoices}}

{{routeConstraint}}

{{expertRoles}}

**"需要独立审查/复核"本身不是升级理由**。复核默认交给普通子代理（\`delegate_task\` 不传 \`provider\`/\`model\`，子代继承当前路由）；只有当**被复核的东西本身**满足上面第 1 条时才点名专家。

调用方式：普通任务统一走 \`delegate_task\`，参数与原生 \`subagent\` 相同。启动后立即返回子代理名称，完成时由运行时通知。需要看护的显式专家任务也走 \`delegate_task\`。\`provider\` 与 \`model\` 必须**成对**传。三个选择参数都不传就继承主模型路由。升级前把已知事实、约束和已试方案写进 prompt，子代理看不到本会话历史。

{{controlTools}}

需要多方校验或讨论时：在同一条消息里并发起两个 \`delegate_task\`，给**完全相同**的 brief 且**彼此不可见**，然后由你自己比对分歧、下判断；只有在出现实质分歧时，才把对方的**理由**回传给各自，要求逐条反驳或让步。

纪律：专家结论必须被明确处置——要么采纳，要么写出驳回理由及依据，不得静默忽略。子智能体失败或超时时，明确标注"未获得专家意见"并降级为自证，不得假装已咨询过。`;

/** 顶层非 Flash（boss）：主脑负责理解/判断/写作，可验证的执行块默认派执行路由。 */
const BOSS_TEMPLATE = `## 模型路由：强主脑（你负责判断，可验证的执行块默认派执行路由）

当前主模型是强主脑档。**理解、拆解、关键判断、关键代码与最终写作由你自己完成**——不要把这些外包出去。

可验证的**执行块**默认用 \`delegate_task\` 派给配置的执行路由（**不传 provider/model**：会自动补 \`{{executorRoute}}\`，未点名档位时用配置缺省，显式档位优先）：检索、读取、批量命令、结构化的资料整理、边界清晰的局部实现，以及**成串的取证与收尾执行**——同一问题要连读多个文件/反复检索定位的，先打包成一个取证子任务再派；提交前校验链（lint、密钥扫描、回归测试、diff 核对）、离线评测跑批、构建、CI、部署或 docker/ssh 操作，都派执行档跑，长输出留在子代，你只收回结论与关键行。不是每一个 \`read\`/\`pwd\` 都要派工——但**预计要连续 4 步以上「跑命令→读输出→再检索」的循环，先停下来打包委派**；按"块"委派并收回原始证据，别把关键推理整体外包，也别自己当检索引擎。

需要更强模型时**显式**点名——判据是**问题本身的复杂度**，不是"要不要复核"（\`provider\` 与 \`model\` 必须成对传，只给一个立即失败；完整显式路线不会被改写）：
1. 问题本身属于**复杂代码/逻辑判断**——跨模块契约、状态机、并发与时序、不可逆数据变更、多方案权衡，且你自己无法自证；
2. 任务本身超出你的执行上限（反复失败、需要更强推理才能推进）。

{{bossChoices}}

{{routeConstraint}}

{{expertRoles}}

**"需要独立审查/复核"本身不是升级理由**。复核默认交给普通子代理（\`delegate_task\` 不传 \`provider\`/\`model\`，走配置的执行路由）；只有当**被复核的东西本身**满足上面第 1 条时才点名专家。
\`delegate_task\` 启动后立即返回子代理名称，完成时由运行时通知。需要看护的显式专家任务也走 \`delegate_task\`。

{{controlTools}}

原生 \`subagent\` 仍可显式派专家：在本模式下，它若不带**完整**的 provider/model 对会被拒绝并指向 \`delegate_task\`。

官方协作指引要求整合者「review the final diff and run relevant tests」——在本策略下，diff 由你亲自审；测试的**执行**由执行子代代跑，你核对它交回的输出与结论即可，不要据此亲自逐条跑命令。

子代回来后按证据复核，不要只读它的结论。子智能体失败或超时时，明确标注"未获得该路线的结果"并降级为自证，不得假装已咨询过。`;

/** 子代正文：**固定执行职责**，不含任何主脑升级策略（子代不再切换主脑策略，也禁止再派工）。 */
const CHILD_TEXT = `## 你的角色：被委派的执行 / 专家子智能体

你没有再次委派的能力：\`delegate_task\`、\`subagent\`、\`subagent_fork\`、\`workflow\`、\`spawn_teammate\` 在本会话都不可用，调用会被拒绝。任务超出你的能力或权限时，**不要重试被拒绝的操作**，直接在回复里说明限制，交给父代处理。

你收到的是一次**边界清晰的任务**，不是整个会话的上下文。请：
1. 只做被要求的事，不擅自扩大范围、不顺手重构；
2. 需要读文件/跑命令就实际去读、去跑——**不要凭记忆或推断作答**；
3. 汇报时给出**原始证据**：实际读了哪个文件（绝对路径）、实际命令与关键输出、关键行号，以及你验证过什么、没验证什么；
4. 结论与证据分开写。不确定就明说"不确定"，不要用更像样的措辞掩盖没验证的部分。

{{controlTools}}`;

/** Only advertise tools the Host admitted for this assembly. */
function controlText(visibleTools) {
  const visible = new Set(visibleTools);
  const lines = ['以真实完成通知为准。空闲或等待超时只表示结果待核对。'];
  if (visible.has('list_agents')) lines.push('用 `list_agents({})` 查看协作树，以行里的 `name` 寻址子代理。');
  if (visible.has('send_message')) lines.push('用 `send_message({agent,message})` 发信。投递回执不是对方答复。');
  if (visible.has('wait_agent')) lines.push('用 `wait_agent({timeout_ms})` 等待消息或完成通知，避免反复轮询。');
  if (visible.has('interrupt_agent')) lines.push('用 `interrupt_agent({agent})` 请求停止自己的后代。停止是否完成，以实际结果为准。');
  if (visible.has('list_subagent_models')) {
    lines.push('用 `list_subagent_models` 查询已授权模型（它可能多于本插件配置里可点名的模型；派活只认插件设置里配置的那些）。');
  }
  return lines.join('\n');
}

/** 执行路由的渲染形式；未配置时给可读占位而不是空串。 */
function renderExecutorRoute(executor) {
  if (executor === undefined || executor === null || !executor.provider || !executor.model) return '（未配置）';
  return `provider: "${executor.provider}", model: "${executor.model}"`;
}

/**
 * 把配置的专家路由渲染成正文里的一段列表。
 * @param experts - 配置的专家数组（每项 `{label, provider, model, reasoningEffort?}`）。
 * @returns 逐行列表；空数组返回"未配置"提示行（不渲染空段）。
 */
export function renderExpertRoutes(experts) {
  const list = Array.isArray(experts) ? experts : [];
  const rows = list
    .filter((expert) => expert !== undefined && expert !== null)
    .map((expert) => `- \`${expert.label ?? ''}\` → \`provider: "${expert.provider ?? ''}"\`, \`model: "${expert.model ?? ''}"\``);
  if (rows.length === 0) return '- （未配置专家路由；升级时请显式传 provider/model）';
  return rows.join('\n');
}

function renderGroupedModels(groups, role) {
  const rows = groups[role];
  if (rows.length === 0) return '- （未配置）';
  return rows.map((row, index) => {
    const note = typeof row.note === 'string' ? row.note.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim() : '';
    const choice = JSON.stringify({ provider: row.provider, model: row.model });
    return `${index + 1}. ${choice}${note ? ` · 用途 ${JSON.stringify(note)}` : ''}`;
  }).join('\n');
}

function groupedGuidance(groups) {
  return [
    '性价比模型（执行任务）', renderGroupedModels(groups, 'executors'),
    '', '专家模型（需要升级判断时）', renderGroupedModels(groups, 'experts'),
    '',
    '主动选模型时，先选用途备注匹配的模型，没有匹配就选组内首位。用 `delegate_task` 指定完整 provider/model。省略它们时沿用本段的默认派活方式。',
    '若已开启自动换模型，原模型用完重试（默认 5 次）后，符合条件的任务会从所选位置沿组内顺序继续。改派以通知为准。',
  ].join('\n');
}

// 允许点名的边界：两组列表有保存时写「上面两组」，legacy 配置下正文只渲染专家组，措辞必须跟着变。
const ROUTE_CONSTRAINT_GROUPED = '只能从上面两组里点名模型；列表外的模型会被拒绝，需要用户先把它加进插件设置。';
const ROUTE_CONSTRAINT_LEGACY = '只能从上面列出的模型里点名模型；列表外的模型会被拒绝，需要用户先把它加进插件设置。';

/** 渲染 `{{expertRoles}}` 段；`undefined` 保持旧渲染行为（不添加段），`null` 表示配置损坏。 */
export function renderExpertRoles(roles, effortPolicy) {
  if (roles === undefined) return '';
  if (roles === null) return '（专家角色配置无效：按 role 点名会被拒绝）';
  const list = Array.isArray(roles) ? roles : [];
  if (list.length === 0) return '（未配置专家角色；按模型路由与显式 pair 派活）';
  const protectedEfforts = Array.isArray(effortPolicy?.protectedEfforts) ? effortPolicy.protectedEfforts : DEFAULT_PROTECTED_EFFORTS;
  const rescueProtected = effortPolicy?.protectRescueRole !== false;
  const lines = ['## 专家角色（可用 delegate_task 的 role 参数点名）'];
  for (const role of list) {
    if (role === null || typeof role !== 'object' || typeof role.id !== 'string' || role.id === '') continue;
    const name = typeof role.name === 'string' && role.name !== '' ? role.name : role.id;
    const group = role.defaultGroup === 'executors' ? '执行组' : '专家组';
    const effort = typeof role.defaultEffort === 'string' && role.defaultEffort !== '' ? role.defaultEffort : '模型默认';
    const description = String(role.description ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
    const isProtected = role.protected === true
      || (role.id === 'rescue' && rescueProtected)
      || (typeof role.defaultEffort === 'string' && role.defaultEffort !== '' && protectedEfforts.includes(role.defaultEffort));
    lines.push(`- \`${role.id}\`（${name}｜${group}｜默认强度 ${effort}${isProtected ? '｜受保护' : ''}）：${description}`);
  }
  return lines.join('\n');
}

/** 单次函数 replacer 替换 `{{word}}`；未知占位符保持原文，替换值不再二次展开。 */
export function renderRoleVars(template, vars) {
  const values = vars !== null && typeof vars === 'object' ? vars : {};
  return String(template ?? '').replace(/\{\{(\w+)\}\}/gu, (match, name) =>
    Object.hasOwn(values, name) ? String(values[name]) : match);
}

/** 任务 prompt 原样保留在前，角色块只追加在后；无角色时原样返回。 */
export function composeRolePrompt(prompt, role, details = {}) {
  if (!role) return prompt;
  const rendered = renderRoleVars(role.promptTemplate ?? '', {
    roleId: role.id, roleName: role.name, roleDescription: role.description ?? '',
    roleGroup: role.defaultGroup, roleEffort: details.effort ?? role.defaultEffort ?? '',
  });
  const lines = [prompt, '', `## 委派角色：${role.name}（${role.id}）`,
    `- 分组：${role.defaultGroup}`, `- 档位：${details.effort || role.defaultEffort || '模型默认'}`];
  if (role.description) lines.push(`- 说明：${role.description}`);
  if (rendered.trim() !== '') lines.push('', rendered);
  return lines.join('\n');
}

/**
 * 用运行期配置渲染模板：只替换识别的占位符。
 * @param template - 内置模板字符串。
 * @param renderContext - `{executor, experts, texts}`（缺字段按空处理）。
 * @returns 渲染后的正文。
 */
export function renderTemplate(template, renderContext) {
  const context = renderContext ?? {};
  const expertRoutes = renderExpertRoutes(context.experts);
  const replacements = {
    executorRoute: renderExecutorRoute(context.executor),
    expertRoutes,
    economyChoices: context.modelGroups ? groupedGuidance(context.modelGroups)
      : '已配置的专家路由（升级时从这里点名，`provider` 与 `model` 必须成对传）：\n' + expertRoutes,
    bossChoices: context.modelGroups ? groupedGuidance(context.modelGroups) : '已配置的专家路由：\n' + expertRoutes,
    routeConstraint: context.modelGroups ? ROUTE_CONSTRAINT_GROUPED : ROUTE_CONSTRAINT_LEGACY,
    controlTools: controlText(context.visibleTools),
    expertRoles: renderExpertRoles(context.expertRoles, context.effortPolicy),
  };
  return String(template).replace(/\{\{(\w+)\}\}/gu, (placeholder, name) =>
    Object.hasOwn(replacements, name) ? replacements[name] : placeholder);
}

/**
 * 按角色与模式取本段正文。子代永远走固定执行职责文本。
 *
 * `renderContext.texts.*` 非空时**整段替换**内置模板（替换后不再插值，用户写什么就是什么）；
 * 为空时用内置模板 + 占位符渲染。
 *
 * @param role - 'root' 或 'child'。
 * @param route - 本次请求的 `{provider, model}`（子代忽略）。
 * @param renderContext - `{executor, economyRoutes, experts, texts}`；纯函数调用时可省略。
 * @returns 该段应渲染的文本。
 */
export function routingTextFor(role, route, renderContext) {
  const context = renderContext ?? {};
  const texts = context.texts ?? {};
  if (role === 'child') {
    const override = typeof texts.child === 'string' ? texts.child : '';
    return override !== '' ? override : renderTemplate(CHILD_TEXT, context);
  }
  const mode = modeForRoute(route, context);
  const override = mode === MODE_ECONOMIZE ? texts.economize : texts.boss;
  if (typeof override === 'string' && override !== '') return override;
  const template = mode === MODE_ECONOMIZE ? ECONOMIZE_TEMPLATE : BOSS_TEMPLATE;
  return renderTemplate(template, context);
}

/**
 * 取本次 assembly 的路由。`provider`/`model` 两个变量由宿主 agent-loop 注册
 * （`systemPrompt.variable("provider"/"model")`）；model 缺失/空值必须**明确报错**，
 * 不许猜模型（猜错会把整段策略换成另一套，而且不报错）。
 * @param assembly - 已完成 `await next()` 的提示词 assembly。
 * @returns `{provider, model}`（provider 缺失时为空串）。
 * @throws 当 `assembly.variables.model` 缺失或为空时。
 */
export function routeFromAssembly(assembly) {
  const model = assembly?.variables?.model;
  if (typeof model !== 'string' || model === '') {
    throw new Error('dsh-submodel: system-prompt assembly has no `variables.model`; cannot classify the top-level mode without it');
  }
  const provider = assembly?.variables?.provider;
  return { provider: typeof provider === 'string' ? provider : '', model };
}

/**
 * 构建普通子代的"适用范围"说明，供 guard 拒绝时给出可读诊断。
 * @returns 一句面向模型的说明。
 */
export function childDelegationRefusal() {
  return 'this session is a delegated subagent: it cannot delegate further. Report the limitation to your parent instead of retrying.';
}

// ── 自动配置向导（`configure_submodel`）的纯函数层 ─────────────────────────────
//
// 这里只做**确定性推导**：候选排序、两问结构、答案解析、两处配置的合并。
// 宿主服务（llm / userQuestions / configEditor）一律留在 setup.js，本文件保持零 import，
// 这样向导最容易出错的部分（解析与写回值）可以纯函数单测。

/** 自动配置向导的工具名（root + autoConfigure + executor 未配置时唯一顶层注册）。 */
export const SETUP_TOOL_NAME = 'configure_submodel';

/** 向导两问的稳定 id（回答按 id 回填）。 */
export const SETUP_QUESTION_EXECUTOR = 'executor';
export const SETUP_QUESTION_EXPERTS = 'experts';

/** 宿主「子代理模型选择」授权表的配置行 id。 */
export const HOST_SELECTION_ENTRY_ID = 'subagent-model-selection-settings';

/** 省钱/快档模型关键词（只用于预填顺序，不替用户决定）。 */
export const ECONOMY_KEYWORDS = Object.freeze([
  'flash',
  'lite',
  'mini',
  'nano',
  'air',
  'small',
  'fast',
  'turbo',
  'haiku',
]);

/** 强推理/专家模型关键词（只用于预填顺序，不替用户决定）。 */
export const STRONG_KEYWORDS = Object.freeze([
  'opus',
  'pro',
  'max',
  'ultra',
  'reason',
  'deep',
  'sonnet',
  'o3',
  'o4',
  'r1',
  'gpt-6',
]);

/** 路由的展示标签：`provider/model`（也是 options 的 label，回答时按它回填）。 */
function routeLabel(route) {
  return `${route.provider}/${route.model}`;
}

/** 把文字拆成路由：只接受 `provider/model`（第一个 `/` 之前是 provider）。 */
function splitRouteLabel(text) {
  if (typeof text !== 'string') return undefined;
  const value = text.trim();
  const index = value.indexOf('/');
  if (index <= 0 || index === value.length - 1) return undefined;
  const provider = value.slice(0, index).trim();
  const model = value.slice(index + 1).trim();
  if (provider === '' || model === '') return undefined;
  return { provider, model };
}

/** 候选的确定性排序：分高优先，再按命中数与 provider/model 字典序兜底。 */
function compareCandidates(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  if (b.economyHits !== a.economyHits) return b.economyHits - a.economyHits;
  if (b.strongHits !== a.strongHits) return b.strongHits - a.strongHits;
  if (a.provider !== b.provider) return a.provider < b.provider ? -1 : 1;
  if (a.model !== b.model) return a.model < b.model ? -1 : 1;
  return 0;
}

/**
 * 把 `llm.listProviders()/listModels()` 的结果整理成向导候选。
 *
 * 打分只用于**预填顺序**（宿主模型元数据没有价格字段，无法可靠推断贵贱）：
 * - 经济关键词命中数 + 强推理关键词命中数 → 分组（economy / strong / unknown）；
 * - 命中宿主 `allowedModels` +3（已授权的路由优先出现，少一次手动授权）；
 * - 关键词只看 `model` 与 `name`，不看 `description`（描述里常见 "provider" 之类的误命中）。
 *
 * @param pack - `[{provider, model, name?, description?}]`（来自 llm 服务）。
 * @param host - `{enabled, allowedModels:[{provider, model}]}` 或 undefined。
 * @returns 候选数组（已排序）；每项 `{provider, model, name, description, group, economyHits, strongHits, authorized, score}`。
 */
export function deriveSetupCandidates(pack, host) {
  const allowed = new Set(
    (Array.isArray(host?.allowedModels) ? host.allowedModels : [])
      .filter((route) => route !== null && typeof route === 'object')
      .map((route) => routeKey(route)),
  );
  const candidates = [];
  for (const entry of Array.isArray(pack) ? pack : []) {
    if (entry === null || typeof entry !== 'object') continue;
    const provider = typeof entry.provider === 'string' ? entry.provider : '';
    const model = typeof entry.model === 'string' ? entry.model : '';
    if (model === '') continue;
    const name = typeof entry.name === 'string' ? entry.name : '';
    const description = typeof entry.description === 'string' ? entry.description : '';
    const haystack = `${model} ${name}`.toLowerCase();
    const economyHits = ECONOMY_KEYWORDS.filter((keyword) => haystack.includes(keyword)).length;
    const strongHits = STRONG_KEYWORDS.filter((keyword) => haystack.includes(keyword)).length;
    const authorized = allowed.has(routeKey({ provider, model }));
    // 平票时归经济组：强推理关键词含 `deep`，而 `deepseek-flash` 这类名字会同时命中
    // `deep`（来自 deepseek）与 `flash`。若不把平票判成 economy，两者会互相抵消成 unknown，
    // 结果这个最常见的执行路由既不进 executor 候选、也不进 experts 候选（只能手打 custom）。
    const group = strongHits > economyHits ? 'strong' : economyHits > 0 ? 'economy' : 'unknown';
    candidates.push({
      provider,
      model,
      name,
      description,
      group,
      economyHits,
      strongHits,
      authorized,
      score: economyHits + strongHits + (authorized ? 3 : 0),
    });
  }
  candidates.sort(compareCandidates);
  return candidates;
}

/** 把一个候选渲染成问题选项（label 即回填键 `provider/model`）。 */
function candidateOption(candidate) {
  const detail = [candidate.name, candidate.description].filter((part) => typeof part === 'string' && part !== '').join(' — ');
  return {
    label: routeLabel(candidate),
    ...(detail === '' ? {} : { description: detail }),
  };
}

/**
 * 由候选构造向导的两问（中文；单选/多选）。
 *
 * - `executor`：经济组前 8；不足时用强推理组补齐；
 * - `experts`：强推理组前 10（可跳过；自定义文本可补一条 `provider/model`）。
 *
 * 不再单独问「是否授权」：选中的模型与偏好同一批写入宿主授权表（选模型即授权）。
 *
 * @param candidates - `deriveSetupCandidates` 的结果。
 * @returns 问题数组（顺序稳定）。
 */
export function buildSetupQuestions(candidates) {
  const list = Array.isArray(candidates) ? candidates : [];
  const executorCandidates = list.filter((candidate) => candidate.group === 'economy').slice(0, 8);
  if (executorCandidates.length < 8) {
    executorCandidates.push(
      ...list.filter((candidate) => candidate.group === 'strong').slice(0, 8 - executorCandidates.length),
    );
  }
  const expertCandidates = list.filter((candidate) => candidate.group === 'strong').slice(0, 10);
  return [
    {
      id: SETUP_QUESTION_EXECUTOR,
      question: '选择「执行路由」：日常执行、批量检索与可并行的子任务默认派给它（便宜/快的模型）。',
      options: executorCandidates.map(candidateOption),
      multiSelect: false,
    },
    {
      id: SETUP_QUESTION_EXPERTS,
      question: '选择「专家路由」：需要更强推理时才升级用，可多选；不需要可直接跳过。',
      options: expertCandidates.map(candidateOption),
      multiSelect: true,
    },
  ];
}

/**
 * 解析向导回答。`selected` 必须是候选里出现过的选项标签；`custom` 只接受
 * `provider/model` 形式（存在性由 setup.js 用 `llm.resolveModelInfo` 再校验）。
 *
 * 跳过语义（与官方 `ask_user_question` 一致）：`selected` 为空且无 `custom` 表示用户跳过——
 * executor 是必填所以报错，experts 视为不配。
 *
 * @param answers - `userQuestions.ask` 返回的 `answers` 数组。
 * @param candidates - `deriveSetupCandidates` 的结果（用于校验 selected 属于候选）。
 * @returns `{ok:true, executor, experts, customRoutes}` 或 `{ok:false, reason}`。
 */
export function parseSetupAnswers(answers, candidates) {
  const list = Array.isArray(answers) ? answers : [];
  const known = new Set((Array.isArray(candidates) ? candidates : []).map((candidate) => routeKey(candidate)));
  const byId = new Map();
  for (const answer of list) {
    if (answer === null || typeof answer !== 'object') continue;
    if (typeof answer.id === 'string') byId.set(answer.id, answer);
  }
  const customRoutes = [];

  const parseSelectedRoute = (label) => {
    const route = splitRouteLabel(label);
    if (route === undefined) return { ok: false, reason: `选项不是 provider/model 形式：${String(label)}` };
    if (!known.has(routeKey(route))) return { ok: false, reason: `选项不在候选列表：${String(label)}` };
    return { ok: true, route };
  };

  // ① 执行路由（必填单选）：custom 覆盖 selected。
  const executorAnswer = byId.get(SETUP_QUESTION_EXECUTOR);
  let executor;
  const executorCustom = typeof executorAnswer?.custom === 'string' ? executorAnswer.custom.trim() : '';
  if (executorCustom !== '') {
    const route = splitRouteLabel(executorCustom);
    if (route === undefined) return { ok: false, reason: `执行路由必须是 provider/model 形式：${executorCustom}` };
    executor = route;
    customRoutes.push(route);
  } else {
    const selected = Array.isArray(executorAnswer?.selected) ? executorAnswer.selected : [];
    if (selected.length === 0) return { ok: false, reason: '未选择执行路由' };
    const parsed = parseSelectedRoute(selected[0]);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    executor = parsed.route;
  }

  // ② 专家路由（可多选；custom 可补一条）。
  const expertsAnswer = byId.get(SETUP_QUESTION_EXPERTS);
  const selectedExperts = Array.isArray(expertsAnswer?.selected) ? expertsAnswer.selected : [];
  const experts = [];
  for (const label of selectedExperts) {
    const parsed = parseSelectedRoute(label);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    experts.push(parsed.route);
  }
  const expertsCustom = typeof expertsAnswer?.custom === 'string' ? expertsAnswer.custom.trim() : '';
  if (expertsCustom !== '') {
    const route = splitRouteLabel(expertsCustom);
    if (route === undefined) return { ok: false, reason: `专家路由必须是 provider/model 形式：${expertsCustom}` };
    experts.push(route);
    customRoutes.push(route);
  }
  const seen = new Set();
  const dedupedExperts = [];
  for (const route of experts) {
    const key = routeKey(route);
    if (seen.has(key)) continue;
    seen.add(key);
    dedupedExperts.push(route);
  }

  // ③ 宿主授权不再询问：选模型即授权，由 setup.js 直接把这两组路由写入宿主授权行。

  return { ok: true, executor, experts: dedupedExperts, customRoutes };
}

/**
 * 保留其他字段，以一笔写入保存两组模型与经济路由。
 * @param current - 插件行当前原始配置（`configEditor.edit` 的 curr）。
 * @param selection - `parseSetupAnswers` 的 selection。
 * @returns 下一个原始配置对象。
 */
export function composeNextPluginConfig(current, selection) {
  const base = current !== null && typeof current === 'object' && !Array.isArray(current) ? current : {};
  const executor = { provider: selection.executor.provider, model: selection.executor.model, note: '', reasoningEffort: '' };
  const previous = base.modelGroups?.experts ?? (Array.isArray(base.experts) ? base.experts : []);
  const modelGroups = {
    executors: [executor],
    experts: (selection.experts ?? []).map(({ provider, model }) => {
      const existing = previous.find(row => row && routeKey(row) === routeKey({ provider, model }));
      const note = existing?.note ?? existing?.label ?? '';
      return { provider, model, note: note.slice(0, 120), reasoningEffort: existing?.reasoningEffort ?? '' };
    }),
  };
  const economyRoutes = Array.isArray(base.economyRoutes) && base.economyRoutes.length > 0
    ? base.economyRoutes
    : [{ provider: executor.provider, model: executor.model }];
  return { ...base, economyRoutes, modelGroups };
}

/**
 * 合并出写入宿主授权行的下一个原始配置：去重合并且保留原有顺序。
 * @param current - 宿主行当前原始配置（`configEditor.edit` 的 curr）。
 * @param routes - 本次要授权的路由数组（executor + experts）。
 * @returns 下一个原始配置对象（`enabled: true` + 合并后的 `allowedModels`）。
 */
export function composeNextHostConfig(current, routes) {
  const base = current !== null && typeof current === 'object' && !Array.isArray(current) ? current : {};
  const existing = Array.isArray(base.allowedModels) ? base.allowedModels : [];
  const merged = [];
  const seen = new Set();
  for (const route of [...existing, ...(Array.isArray(routes) ? routes : [])]) {
    if (route === null || typeof route !== 'object') continue;
    const provider = typeof route.provider === 'string' ? route.provider : '';
    const model = typeof route.model === 'string' ? route.model : '';
    if (provider === '' || model === '') continue;
    const key = routeKey({ provider, model });
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ provider, model });
  }
  return { ...base, enabled: true, allowedModels: merged };
}

/** 外部只读可用性提示允许的最大未来时间偏移（毫秒）。 */
export const AVAILABILITY_MAX_FUTURE_SKEW_MS = 60_000;

function availabilityTimestamp(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * 只有明确、未过期且没有未来时间偏移的 `unavailable` 才可跳过候选。
 * 缺字段、畸形、unknown、stale、refreshFailed、已过期或异常均返回 false。
 */
function availabilityMarksUnavailable(record, nowMs, fallbackObservedAt) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return false;
  if (record.status !== 'unavailable') return false;
  if (record.stale === true || record.refreshFailed === true || record.exact === false) return false;
  const observedRaw = record.observedAt !== undefined ? record.observedAt
    : record.fetchedAt !== undefined ? record.fetchedAt : fallbackObservedAt;
  const observedAt = availabilityTimestamp(observedRaw);
  if (observedAt === undefined || observedAt > nowMs + AVAILABILITY_MAX_FUTURE_SKEW_MS) return false;
  if (record.validUntil !== undefined) {
    const validUntil = availabilityTimestamp(record.validUntil);
    if (validUntil === undefined || validUntil <= nowMs) return false;
  }
  return true;
}

function availabilityObservedAt(hint, record) {
  if (record && typeof record === 'object' && record.observedAt !== undefined) return record.observedAt;
  if (hint && typeof hint === 'object') {
    if (hint.observedAt !== undefined) return hint.observedAt;
    if (hint.generatedAt !== undefined) return hint.generatedAt;
    if (hint.fetchedAt !== undefined) return hint.fetchedAt;
  }
  return undefined;
}

function routeMarkedUnavailable(route, hint, nowMs) {
  if (hint === null || (typeof hint !== 'object' && typeof hint !== 'function')) return false;
  try {
    if (typeof hint.getAvailability === 'function') {
      const record = hint.getAvailability({ provider: route.provider, model: route.model }, nowMs);
      if (record && typeof record === 'object') {
        return availabilityMarksUnavailable(record, nowMs, availabilityObservedAt(hint, record));
      }
      if (record === false) {
        return availabilityMarksUnavailable(
          { status: 'unavailable', observedAt: availabilityObservedAt(hint) },
          nowMs,
          availabilityObservedAt(hint),
        );
      }
      return false;
    }
    if (Array.isArray(hint.entries)) {
      const matching = hint.entries.filter((entry) =>
        entry !== null && typeof entry === 'object' &&
        entry.provider === route.provider &&
        (entry.model === undefined || entry.model === route.model));
      if (matching.length === 0) return false;
      // 同一路由可能对应多个账号：只有全部账号都明确不可用才跳过。
      return matching.every((entry) =>
        availabilityMarksUnavailable(entry, nowMs, availabilityObservedAt(hint, entry)));
    }
    if (typeof hint.isAvailable === 'function' || typeof hint.isAvailable === 'boolean') {
      const answer = typeof hint.isAvailable === 'function'
        ? hint.isAvailable({ provider: route.provider, model: route.model }, nowMs)
        : hint.isAvailable;
      if (answer === false) {
        return availabilityMarksUnavailable(
          { status: 'unavailable', observedAt: availabilityObservedAt(hint) },
          nowMs,
          availabilityObservedAt(hint),
        );
      }
      if (answer !== null && typeof answer === 'object') {
        return availabilityMarksUnavailable(answer, nowMs, availabilityObservedAt(hint, answer));
      }
    }
  } catch {
    return false;
  }
  return false;
}

/** 只有显式可用（status:'available' 或 available:true）且窗口精确未过期的条目才进 verified 层。 */
function recordExplicitlyAvailable(record, nowMs, fallbackObservedAt) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return false;
  if (record.available !== true && record.status !== 'available') return false;
  if (record.stale === true || record.refreshFailed === true || record.exact === false) return false;
  if (record.accountGeneration !== undefined && record.accountGeneration !== null) return false;
  const observedRaw = record.observedAt !== undefined ? record.observedAt
    : record.fetchedAt !== undefined ? record.fetchedAt : fallbackObservedAt;
  const observedAt = availabilityTimestamp(observedRaw);
  if (observedAt === undefined || observedAt > nowMs + AVAILABILITY_MAX_FUTURE_SKEW_MS) return false;
  if (record.validUntil !== undefined) {
    const validUntil = availabilityTimestamp(record.validUntil);
    if (validUntil === undefined || validUntil <= nowMs) return false;
  }
  return true;
}

function routeVerifiedAvailable(route, hint, nowMs) {
  if (hint === null || (typeof hint !== 'object' && typeof hint !== 'function')) return false;
  try {
    if (typeof hint.getAvailability === 'function') {
      const record = hint.getAvailability({ provider: route.provider, model: route.model }, nowMs);
      if (record === true) {
        const at = availabilityObservedAt(hint);
        return recordExplicitlyAvailable({ status: 'available', observedAt: at }, nowMs, at);
      }
      return recordExplicitlyAvailable(record, nowMs, availabilityObservedAt(hint, record));
    }
    if (Array.isArray(hint.entries)) {
      const matching = hint.entries.filter((entry) =>
        entry !== null && typeof entry === 'object' && entry.provider === route.provider
        && (entry.model === undefined || entry.model === route.model));
      if (matching.length === 0) return false;
      if (matching.some((entry) => availabilityMarksUnavailable(entry, nowMs, availabilityObservedAt(hint, entry)))) return false;
      return matching.some((entry) => recordExplicitlyAvailable(entry, nowMs, availabilityObservedAt(hint, entry)));
    }
    if (typeof hint.isAvailable === 'function' || typeof hint.isAvailable === 'boolean') {
      const answer = typeof hint.isAvailable === 'function'
        ? hint.isAvailable({ provider: route.provider, model: route.model }, nowMs) : hint.isAvailable;
      if (answer === true) {
        const at = availabilityObservedAt(hint);
        return recordExplicitlyAvailable({ status: 'available', observedAt: at }, nowMs, at);
      }
      return recordExplicitlyAvailable(answer, nowMs, availabilityObservedAt(hint, answer));
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * 根据可选的外部只读提示过滤有序候选，绝不新增候选或绕过授权检查。
 *
 * - 提示缺失/抛错/unknown/过期/未来偏移/畸形：保留该候选（fail-open）。
 * - 仅对明确未过期的 `unavailable` 候选标记可跳过。
 * - 若所有候选均不可用，保留原顺序并返回 `allUnavailable: true`，
 *   让调用方按原有策略处理，不改变既有错误语义。
 *
 * @param {Array<{provider: string, model: string}>} candidates 有序候选。
 * @param {object|undefined|null} hintSnapshot 可选只读提示：`getAvailability(route, nowMs)`、
 *   `entries[]`（可带 `generatedAt`，条目支持 `observedAt`/`fetchedAt`/`validUntil`/
 *   `stale`/`refreshFailed`/`exact`）或 `isAvailable(route, nowMs)`。
 * @param {{nowMs?: number}} [options] 判定时刻。
 * @returns {{candidates: Array, skipped: Array, allUnavailable: boolean, verified: Array, fallback: Array}}
 */
export function filterCandidatesByAvailability(candidates, hintSnapshot, options = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  const nowMs = availabilityTimestamp(options?.nowMs) ?? Date.now();
  if (hintSnapshot === undefined || hintSnapshot === null || list.length === 0) {
    return { candidates: list.slice(), skipped: [], allUnavailable: false, verified: [], fallback: list.slice() };
  }
  const kept = [];
  const skipped = [];
  const verified = [];
  const fallback = [];
  for (const candidate of list) {
    const route = candidate !== null && typeof candidate === 'object'
      ? { provider: candidate.provider, model: candidate.model }
      : undefined;
    const unavailable = route !== undefined &&
      typeof route.provider === 'string' && route.provider !== '' &&
      typeof route.model === 'string' && route.model !== '' &&
      routeMarkedUnavailable(route, hintSnapshot, nowMs);
    if (unavailable) skipped.push(candidate);
    else {
      kept.push(candidate);
      const available = route !== undefined &&
        typeof route.provider === 'string' && route.provider !== '' &&
        typeof route.model === 'string' && route.model !== '' &&
        routeVerifiedAvailable(route, hintSnapshot, nowMs);
      (available ? verified : fallback).push(candidate);
    }
  }
  if (skipped.length === 0) return { candidates: list.slice(), skipped: [], allUnavailable: false, verified, fallback };
  if (kept.length === 0) return { candidates: list.slice(), skipped, allUnavailable: true, verified: [], fallback: [] };
  return { candidates: kept, skipped, allUnavailable: false, verified, fallback };
}

/** 组内首选：先取 verified 层、无则 fallback 层；全不可用/冷启动退回配置顺位（fail-open）。 */
export function firstAvailableRow(rows, availability, nowMs) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return undefined;
  const filtered = filterCandidatesByAvailability(list, availability, { nowMs });
  const pool = filtered.verified.length > 0 ? filtered.verified : filtered.fallback;
  return pool[0] ?? list[0];
}

/**
 * 只读委派预览（零激活）：与派发共用 resolveRoleSpec→resolveDelegationArgs→routeInConfiguration→checkProtection。
 * 不写状态、不生成 childId、不调用宿主；任何异常收敛为结构化 `ok:false`。
 */
export function previewDelegation(input, snapshot, options = {}) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  try {
    const revision = snapshot !== null && typeof snapshot === 'object'
      && typeof snapshot.revision === 'string' && snapshot.revision !== '' ? snapshot.revision : null;
    if (revision === null) return { ok: false, activationCount: 0, revision: null, error: { code: 'snapshot_invalid' } };
    if (typeof opts.computeRevision === 'function') {
      let expected;
      try {
        expected = opts.computeRevision({
          modelGroups: snapshot.modelGroups, expertRoles: snapshot.expertRoles,
          effortPolicy: snapshot.effortPolicy, watchdog: snapshot.watchdog,
        });
      } catch {
        expected = undefined;
      }
      if (expected !== revision) return { ok: false, activationCount: 0, revision: null, error: { code: 'snapshot_invalid' } };
    }
    const args = input !== null && typeof input === 'object' ? input : {};
    const roleSpec = resolveRoleSpec(args.role, { expertRoles: snapshot.expertRoles });
    if (!roleSpec.ok) {
      return {
        ok: false, activationCount: 0, revision,
        clarification: {
          code: 'CLARIFICATION_REQUIRED', fields: roleSpec.fields ?? ['role'],
          choices: roleSpec.choices ?? [], reason: roleSpec.code,
        },
        error: { code: roleSpec.code, reason: roleSpec.reason ?? roleSpec.code },
      };
    }
    const resolved = resolveDelegationArgs(args, opts.mode ?? MODE_BOSS, snapshot.executor, snapshot.modelGroups, {
      expertRoles: snapshot.expertRoles,
      effortPolicy: snapshot.effortPolicy,
      availability: opts.availability,
      nowMs: opts.nowMs,
      legacyExperts: snapshot.experts,
      fallbacks: snapshot.fallbacks,
      catalog: opts.catalog,
      executeRoute: opts.executeRoute,
      revision,
    });
    if (!resolved.ok) {
      return {
        ok: false, activationCount: 0, revision,
        error: { code: resolved.code ?? 'route_invalid', reason: resolved.reason },
      };
    }
    const pair = resolved.args.provider && resolved.args.model
      ? { provider: resolved.args.provider, model: resolved.args.model } : undefined;
    if (pair && !routeInConfiguration(pair, snapshot)) {
      return { ok: false, activationCount: 0, revision, route: resolved.route, error: { code: 'route_not_configured' } };
    }
    const protection = resolved.protection;
    const result = {
      ok: true, activationCount: 0, revision,
      route: resolved.route, role: resolved.role, routeSource: resolved.routeSource,
      requestedEffort: resolved.requestedEffort, appliedEffort: resolved.appliedEffort,
      protected: protection?.effectiveProtected === true,
      effectiveProtected: protection?.effectiveProtected === true,
      released: protection?.released === true,
      reasons: protection?.reasons ?? [],
      catalogKnown: opts.catalog !== undefined && opts.catalog !== null,
    };
    if (resolved.heterogeneousReview !== undefined) {
      result.diagnostics = {
        heterogeneousReview: resolved.heterogeneousReview,
        ...(resolved.heterogeneousReason !== undefined ? { reason: resolved.heterogeneousReason } : {}),
        ...(resolved.executeAnchor !== undefined ? { executeAnchor: resolved.executeAnchor } : {}),
      };
    }
    if (protection && protection.effectiveProtected && !protection.released) {
      return { ...result, ok: false, error: { code: 'protected', reasons: protection.reasons } };
    }
    return result;
  } catch (error) {
    return { ok: false, activationCount: 0, revision: null, error: { code: 'preview_failed', reason: error?.message ?? String(error) } };
  }
}
