import z from '@deepseek-ai/schemastery';
import { createHash } from 'node:crypto';
import { ROUTING_ORDER, routeKey } from './policy.js';

export const CONFIG_ENTRY = 'submodel';
export const SETUP_FIELDS = Object.freeze([
  'modelGroups', 'economyRoutes', 'effortPolicy', 'expertRoles',
]);
export const WATCHDOG_DEFAULTS = Object.freeze({
  mode: 'off', tiers: Object.freeze(['expert']), warnTokens: 100_000, graceMs: 60_000, maxRetries: 1,
});
export const EFFORT_TIERS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const EXPERT_ROLE_GROUPS = Object.freeze(['executors', 'experts']);
export const ROLE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
export const EFFORT_POLICY_DEFAULTS = Object.freeze({
  protectedEfforts: Object.freeze(['max']),
  protectRescueRole: true,
  preferHeterogeneousReview: true,
});

const ROLE_IDENT = /^[^\p{Cc}]*[^\p{Cc}\s][^\p{Cc}]*$/u;

const builtinRole = (id, name, description, defaultGroup, defaultEffort, promptTemplate, isProtected = false) =>
  Object.freeze({
    id, name, description, defaultGroup, provider: '', model: '', defaultEffort, promptTemplate,
    protected: isProtected, builtIn: true,
  });

/** 内置 9 个默认专家角色（对齐 spec §4）；provider/model 一律为空串，不携带任何私有路由名。 */
export const DEFAULT_EXPERT_ROLES = Object.freeze([
  builtinRole('planner', '规划者', '拆解任务、依赖关系与写入范围，产出可执行计划与验收标准。', 'experts', 'xhigh',
    '先确认范围与验收标准，再输出带依赖顺序的执行计划；标明并行/串行与写入边界，不要直接修改文件。'),
  builtinRole('researcher', '研究者', '检索、核对与汇总证据，区分已核实事实与推断。', 'executors', 'medium',
    '只回报可核验的证据与来源；明确标注未验证项，不要把推断写成事实。'),
  builtinRole('implementer', '实现者', '在声明边界内完成最小干净实现，并运行相关测试。', 'executors', 'high',
    '只修改任务声明范围内的文件；完成最小实现后运行相关测试，并回报真实命令输出。'),
  builtinRole('frontend', '前端', '实现界面交互、可访问性与双语展示，并验证布局和焦点。', 'executors', 'high',
    '在给定 UI 范围内实现；关注键盘可达性、焦点、aria 与 EN/ZH 文案一致性，回报实际验证情况。'),
  builtinRole('backend', '后端', '实现服务端逻辑、配置校验与持久化语义，覆盖失败路径。', 'executors', 'high',
    '保持接口与数据契约稳定；对失败路径做显式校验并补测试，回报未覆盖的边界。'),
  builtinRole('integrator', '整合者', '整合多路结果、审阅最终差异并运行回归验收。', 'experts', 'high',
    '核对所有改动与约束，整合结果并运行相关回归；指出未覆盖风险，不掩盖测试失败。'),
  builtinRole('reviewer', '审阅者', '独立审阅高风险变更，优先寻找缺陷、反例与安全风险。', 'experts', 'high',
    '按正确性、安全性、兼容性审阅变更；给出可定位的问题、反例与最小复现，区分阻塞项与建议。'),
  builtinRole('verifier', '验证者', '独立复跑关键验证，核对声明与证据是否一致。', 'executors', 'medium',
    '复跑关键验证并核对声明与证据；逐项标注通过、失败、未运行，不得虚报已验证。'),
  builtinRole('rescue', '兜底救援', '处理反复失败或已被证伪的高难问题，要求受保护首派且不自动重试。', 'experts', 'xhigh',
    '先说明已尝试方案为何失败，再给可验证的下一步；处理超出常规能力且需要更强推理的问题。', true),
]);
export const BUILTIN_EXPERT_ROLE_IDS = Object.freeze(DEFAULT_EXPERT_ROLES.map(role => role.id));

/** The host projects and then serializes the form schema again. Keep runtime-only validation off the wire. */
function validatedLiveField(shape, defaults, validate) {
  const form = shape.default(defaults).volatile();
  const field = z.transform(shape, validate, true).default(defaults).volatile();
  Object.defineProperty(field, 'toJSON', { value: form.toJSON.bind(form) });
  return field;
}

const pair = z.object({
  provider: z.string().pattern(/\S/u).required(),
  model: z.string().pattern(/\S/u).required(),
}).required();

const fallbacks = validatedLiveField(z.array(z.object({
  primary: pair,
  alternatives: z.array(pair).required(),
}).required()), [], (rows) => {
  const primaries = new Set();
  for (const { primary, alternatives } of rows) {
    const key = routeKey(primary);
    if (primaries.has(key)) throw new Error('Each primary model can have only one fallback list.');
    primaries.add(key);
    const seen = new Set([key]);
    for (const alternative of alternatives) {
      const candidate = routeKey(alternative);
      if (seen.has(candidate)) throw new Error('A fallback list cannot contain its primary model or a repeated model.');
      seen.add(candidate);
    }
  }
  return rows;
});

// The explicit legacy value survives the host's two form serializations and
// distinguishes older settings from two deliberately empty ordered groups.
const modelRow = z.object({
  provider: z.string().pattern(/^[^\p{Cc}]*[^\p{Cc}\s][^\p{Cc}]*$/u).required(),
  model: z.string().pattern(/^[^\p{Cc}]*[^\p{Cc}\s][^\p{Cc}]*$/u).required(),
  note: z.string().max(120).default(''),
  reasoningEffort: z.string().default(''),
}).required();
const modelGroups = validatedLiveField(z.union(['legacy', z.object({
  executors: z.array(modelRow).required(),
  experts: z.array(modelRow).required(),
}).required()]), 'legacy', (groups) => {
  if (groups === 'legacy') return groups;
  for (const rows of [groups.executors, groups.experts]) {
    if (new Set(rows.map(routeKey)).size !== rows.length) throw new Error('A model may appear only once in each group.');
  }
  return groups;
});

const watchdog = validatedLiveField(z.object({
  mode: z.union(['off', 'notify', 'stop', 'retry']).default(WATCHDOG_DEFAULTS.mode),
  tiers: z.array(z.union(['executor', 'expert']).required()).min(1).max(2).default(WATCHDOG_DEFAULTS.tiers),
  warnTokens: z.number().min(1).max(Number.MAX_SAFE_INTEGER).step(1).default(WATCHDOG_DEFAULTS.warnTokens),
  graceMs: z.number().min(1_000).max(600_000).step(1).default(WATCHDOG_DEFAULTS.graceMs),
  maxRetries: z.number().min(0).max(2).step(1).default(WATCHDOG_DEFAULTS.maxRetries),
}), WATCHDOG_DEFAULTS, (value) => {
  if (new Set(value.tiers).size !== value.tiers.length) throw new Error('Each monitored role must be unique.');
  return value;
});

/** 校验并规范化单个专家角色；schema 与读取路径共用同一规则。 */
export function validateExpertRole(role) {
  if (role === null || typeof role !== 'object' || Array.isArray(role)) throw new Error('expert role must be an object.');
  const { id, builtIn } = role;
  if (typeof id !== 'string' || !ROLE_ID_PATTERN.test(id)) throw new Error('roleIdInvalid: role id must match ^[a-z][a-z0-9_-]{0,31}$');
  if (builtIn !== undefined && typeof builtIn !== 'boolean') throw new Error('roleBuiltInInvalid: builtIn must be a boolean.');
  const isBuiltIn = builtIn === true;
  if (isBuiltIn && !BUILTIN_EXPERT_ROLE_IDS.includes(id)) throw new Error('roleBuiltInMismatch: builtIn=true requires a built-in role id.');
  if (!isBuiltIn && BUILTIN_EXPERT_ROLE_IDS.includes(id)) throw new Error('roleIdReserved: built-in role ids are reserved for built-in roles.');
  const name = role.name ?? '';
  if (typeof name !== 'string' || name === '' || name.length > 40 || /\p{Cc}/u.test(name)) {
    throw new Error('roleNameInvalid: role name must be 1-40 characters without control characters.');
  }
  const description = role.description ?? '';
  if (typeof description !== 'string' || description.length > 240) throw new Error('roleDescriptionTooLong: description must be at most 240 characters.');
  if (/\p{Cc}/u.test(description.replace(/[\r\n]/gu, ''))) throw new Error('roleDescriptionInvalid: description must not contain control characters other than line breaks.');
  const defaultGroup = role.defaultGroup ?? 'experts';
  if (!EXPERT_ROLE_GROUPS.includes(defaultGroup)) throw new Error('roleGroupInvalid: defaultGroup must be executors or experts.');
  const provider = role.provider ?? '';
  const model = role.model ?? '';
  if (typeof provider !== 'string' || typeof model !== 'string') throw new Error('roleBindingPair: provider and model must be strings.');
  if ((provider === '') !== (model === '')) throw new Error('roleBindingPair: choose both provider and model or leave both empty.');
  if (provider !== '' && (!ROLE_IDENT.test(provider) || !ROLE_IDENT.test(model))) {
    throw new Error('roleBindingInvalid: provider and model must be non-empty identifiers without control characters or spaces.');
  }
  const defaultEffort = role.defaultEffort ?? '';
  if (defaultEffort !== '' && !EFFORT_TIERS.includes(defaultEffort)) throw new Error('roleEffortInvalid: defaultEffort must be empty or one of EFFORT_TIERS.');
  const promptTemplate = role.promptTemplate ?? '';
  if (typeof promptTemplate !== 'string' || promptTemplate.length > 4000) throw new Error('rolePromptTooLong: promptTemplate must be at most 4000 characters.');
  if (/\p{Cc}/u.test(promptTemplate.replace(/[\r\n\t]/gu, ''))) throw new Error('rolePromptInvalid: promptTemplate must not contain control characters other than line breaks and tabs.');
  const isProtected = role.protected ?? false;
  if (typeof isProtected !== 'boolean') throw new Error('roleProtectedInvalid: protected must be a boolean.');
  return { id, name, description, defaultGroup, provider, model, defaultEffort, promptTemplate, protected: isProtected, builtIn: isBuiltIn };
}

/** 校验 `'defaults'` 哨兵或 `{ roles: [...] }`；不得在两者间互转。 */
export function validateExpertRoles(value) {
  if (value === 'defaults') return value;
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.roles)) {
    throw new Error('expertRoles must be "defaults" or { roles: [...] }.');
  }
  const seen = new Set();
  const roles = value.roles.map((role) => {
    const normalized = validateExpertRole(role);
    if (seen.has(normalized.id)) throw new Error(`roleIdDuplicate: duplicate role id "${normalized.id}".`);
    seen.add(normalized.id);
    return normalized;
  });
  return { roles };
}

/** 校验强度保护策略；缺失键按默认补齐，非法值显式报错（不去重、不截断）。 */
export function validateEffortPolicy(policy) {
  if (policy === null || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('effortPolicy must be an object.');
  const protectedEfforts = policy.protectedEfforts === undefined ? ['max'] : policy.protectedEfforts;
  if (!Array.isArray(protectedEfforts)) throw new Error('protectedEfforts must be an array.');
  const seen = new Set();
  for (const tier of protectedEfforts) {
    if (!EFFORT_TIERS.includes(tier)) throw new Error(`protectedEfforts contains an unknown effort tier: ${String(tier)}.`);
    if (seen.has(tier)) throw new Error(`protectedEfforts must not contain duplicates: ${tier}.`);
    seen.add(tier);
  }
  const protectRescueRole = policy.protectRescueRole === undefined ? true : policy.protectRescueRole;
  if (typeof protectRescueRole !== 'boolean') throw new Error('protectRescueRole must be a boolean.');
  const preferHeterogeneousReview = policy.preferHeterogeneousReview === undefined ? true : policy.preferHeterogeneousReview;
  if (typeof preferHeterogeneousReview !== 'boolean') throw new Error('preferHeterogeneousReview must be a boolean.');
  return { protectedEfforts: [...protectedEfforts], protectRescueRole, preferHeterogeneousReview };
}

const effortPolicy = validatedLiveField(z.object({
  protectedEfforts: z.array(z.union(EFFORT_TIERS).required()).default(['max']),
  protectRescueRole: z.boolean().default(true),
  preferHeterogeneousReview: z.boolean().default(true),
}), EFFORT_POLICY_DEFAULTS, validateEffortPolicy);

const expertRole = z.object({
  id: z.string().pattern(ROLE_ID_PATTERN).required(),
  name: z.string().min(1).max(40).required(),
  description: z.string().max(240).default(''),
  defaultGroup: z.union(EXPERT_ROLE_GROUPS).default('experts'),
  provider: z.string().default(''),
  model: z.string().default(''),
  defaultEffort: z.union(['', ...EFFORT_TIERS]).default(''),
  promptTemplate: z.string().max(4000).default(''),
  protected: z.boolean().default(false),
  builtIn: z.boolean().default(false),
}).required();

const expertRoles = validatedLiveField(
  z.union(['defaults', z.object({ roles: z.array(expertRole).required() }).required()]),
  'defaults',
  validateExpertRoles,
);

export const Config = z.object({
  enabled: z.boolean().default(true),
  preset: z.string().default('standard'),
  teamFit: z.object({ enabled: z.boolean().default(true) }).default({ enabled: true }),
  toolName: z.string().default('list_subagent_models'),
  order: z.number().default(ROUTING_ORDER),
  executor: z.object({
    provider: z.string().default(''),
    model: z.string().default(''),
    reasoningEffort: z.string().default('max'),
  }).default({ provider: '', model: '', reasoningEffort: 'max' }).volatile(),
  experts: z.array(z.object({
    label: z.string(),
    provider: z.string(),
    model: z.string(),
    reasoningEffort: z.string().default('max'),
  })).default([]).volatile(),
  texts: z.object({
    economize: z.string().default(''),
    boss: z.string().default(''),
    child: z.string().default(''),
  }).default({ economize: '', boss: '', child: '' }),
  guardNativeSubagent: z.boolean().default(true),
  autoConfigure: z.boolean().default(true),
  economyRoutes: z.array(z.object({
    provider: z.string().default(''),
    model: z.string().min(1),
  })).default([]).volatile(),
  fallbacks,
  modelGroups,
  watchdog,
  effortPolicy,
  expertRoles,
});

/** Cordis uses references; direct callers can pass ordinary config values. */
export function readLive(config, field) {
  const value = config?.[field];
  return typeof value?.get === 'function' ? value.get() : value;
}

export function readModelGroups(config) {
  const groups = readLive(config, 'modelGroups');
  return groups && typeof groups === 'object' && !Array.isArray(groups) &&
    Array.isArray(groups.executors) && Array.isArray(groups.experts) ? groups : undefined;
}

export function readExecutor(config, groups = readModelGroups(config)) {
  const executor = groups ? groups.executors[0] : readLive(config, 'executor');
  return {
    provider: executor?.provider ?? '',
    model: executor?.model ?? '',
    reasoningEffort: executor?.reasoningEffort ?? (groups ? '' : 'max'),
  };
}

export function executorConfigured(config) {
  const { provider, model } = readExecutor(config);
  return provider !== '' && model !== '';
}

export function readWatchdog(config) {
  return { ...WATCHDOG_DEFAULTS, ...readLive(config, 'watchdog') };
}

/** 有效强度策略：缺失取默认（冻结克隆）；存在但非法返回 null 以便调用方 fail-closed。 */
export function readEffortPolicy(config) {
  const value = readLive(config, 'effortPolicy');
  if (value === undefined) return freezeTree(structuredClone(EFFORT_POLICY_DEFAULTS));
  try {
    return freezeTree(structuredClone(validateEffortPolicy(value)));
  } catch {
    return null;
  }
}

/** 有效角色数组：`undefined`/`'defaults'` 展开内置 9 个；用户数组原样返回（不与内置合并）；畸形返回 null。 */
export function readExpertRoles(config) {
  const value = readLive(config, 'expertRoles');
  try {
    const roles = value === undefined || value === 'defaults'
      ? DEFAULT_EXPERT_ROLES
      : validateExpertRoles(value).roles;
    return freezeTree(structuredClone([...roles]));
  } catch {
    return null;
  }
}

function freezeTree(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => stableStringify(item === undefined ? null : item)).join(',')}]`;
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

/**
 * 确定性路由配置摘要（`sha256:<hex>`）：键名排序后稳定序列化
 * `modelGroups`/`expertRoles`/`effortPolicy`/`watchdog`。
 * `'defaults'`/缺失先展开为有效默认值，`null`（畸形）以确定标记参与。
 */
export function computeRoutingRevision(fields = {}) {
  const source = fields !== null && typeof fields === 'object' ? fields : {};
  let roles;
  if (Array.isArray(source.expertRoles)) roles = source.expertRoles;
  else if (source.expertRoles === null) roles = null;
  else roles = DEFAULT_EXPERT_ROLES;
  let policy;
  if (source.effortPolicy === null) policy = null;
  else {
    try {
      policy = validateEffortPolicy(source.effortPolicy ?? {});
    } catch {
      policy = null;
    }
  }
  const watchdog = {
    ...WATCHDOG_DEFAULTS,
    ...(source.watchdog !== null && typeof source.watchdog === 'object' ? source.watchdog : {}),
  };
  const modelGroups = source.modelGroups === undefined || source.modelGroups === null ? 'legacy' : source.modelGroups;
  const payload = { modelGroups, expertRoles: roles, effortPolicy: policy, watchdog };
  return `sha256:${createHash('sha256').update(stableStringify(payload)).digest('hex')}`;
}

/** Body, guard and delegation use a single detached policy for the lifetime of a live Agent. */
export function routingSnapshot(config) {
  const modelGroups = readModelGroups(config);
  const experts = modelGroups?.experts ?? readLive(config, 'experts');
  const economyRoutes = readLive(config, 'economyRoutes');
  const resolvedRoles = readExpertRoles(config);
  const resolvedPolicy = readEffortPolicy(config);
  const resolvedWatchdog = readWatchdog(config);
  const snapshot = {
    modelGroups,
    executor: readExecutor(config, modelGroups),
    experts: Array.isArray(experts) ? experts : [],
    economyRoutes: Array.isArray(economyRoutes) ? economyRoutes.filter(row =>
      row && typeof row.model === 'string' && row.model !== '',
    ).map(row => ({ provider: typeof row.provider === 'string' ? row.provider : '', model: row.model })) : [],
    // 看护（watchdog）会用旧备选链显式改派，那条路径同样经过 guard：不把 alternatives 带进
    // 快照，允许集合就漏掉它们，旧配置会被自己的看护误杀。
    fallbacks: Array.isArray(readLive(config, 'fallbacks')) ? readLive(config, 'fallbacks') : [],
    texts: config?.texts ?? {},
    guardNativeSubagent: config?.guardNativeSubagent !== false,
    expertRoles: resolvedRoles,
    effortPolicy: resolvedPolicy,
    watchdog: resolvedWatchdog,
  };
  snapshot.revision = computeRoutingRevision({
    modelGroups: snapshot.modelGroups,
    expertRoles: resolvedRoles,
    effortPolicy: resolvedPolicy,
    watchdog: resolvedWatchdog,
  });
  return freezeTree(structuredClone(snapshot));
}

/** One ordered mutation per namespace, common to a UI save and the setup tool. */
export function settingOps(fields, values) {
  return fields.map(field => ({ op: 'set', path: [field], value: values[field] }));
}
