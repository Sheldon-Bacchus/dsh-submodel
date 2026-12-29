import z from '@deepseek-ai/schemastery';
import {
  ROUTING_ORDER, routeKey, WATCHDOG_DEFAULTS, EFFORT_TIERS, EFFORT_POLICY_DEFAULTS,
  MODEL_TIERS, TIER_LABELS, DEFAULT_PROTECTED_TIERS, MODEL_POOL_DEFAULTS, ROLE_DEFAULT_TIERS,
  DEFAULT_EXPERT_ROLES, BUILTIN_EXPERT_ROLE_IDS, validateEffortPolicy, validateModelPool,
  normalizeModelPool, computeRoutingRevision, revisionPayload,
} from './policy.js';
import { validateTeamCardsConfig } from './cards.js';

export {
  WATCHDOG_DEFAULTS, EFFORT_TIERS, EFFORT_POLICY_DEFAULTS,
  MODEL_TIERS, TIER_LABELS, DEFAULT_PROTECTED_TIERS, MODEL_POOL_DEFAULTS, ROLE_DEFAULT_TIERS,
  DEFAULT_EXPERT_ROLES, BUILTIN_EXPERT_ROLE_IDS, validateEffortPolicy, validateModelPool,
  normalizeModelPool, computeRoutingRevision, revisionPayload,
};

export const CONFIG_ENTRY = 'swarm-system';
export const SETUP_FIELDS = Object.freeze([
  'modelGroups', 'economyRoutes', 'effortPolicy', 'expertRoles',
]);
export const EXPERT_ROLE_GROUPS = Object.freeze(['executors', 'experts']);
export const ROLE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

const ROLE_IDENT = /^[^\p{Cc}]*[^\p{Cc}\s][^\p{Cc}]*$/u;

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
  const name = role.name === undefined ? '' : role.name;
  if (typeof name !== 'string' || name.trim() === '' || name.length > 40 || /\p{Cc}/u.test(name)) {
    throw new Error('roleNameInvalid: role name must be 1-40 characters without control characters.');
  }
  const description = role.description === undefined ? '' : role.description;
  if (typeof description !== 'string' || description.length > 240) throw new Error('roleDescriptionTooLong: description must be at most 240 characters.');
  if (/\p{Cc}/u.test(description.replace(/[\r\n]/gu, ''))) throw new Error('roleDescriptionInvalid: description must not contain control characters other than line breaks.');
  const defaultGroup = role.defaultGroup === undefined ? 'experts' : role.defaultGroup;
  if (!EXPERT_ROLE_GROUPS.includes(defaultGroup)) throw new Error('roleGroupInvalid: defaultGroup must be executors or experts.');
  const defaultTier = role.defaultTier === undefined ? '' : role.defaultTier;
  if (typeof defaultTier !== 'string' || (defaultTier !== '' && !MODEL_TIERS.includes(defaultTier))) {
    throw new Error('roleTierInvalid: defaultTier must be empty or one of MODEL_TIERS.');
  }
  const provider = role.provider === undefined ? '' : role.provider;
  const model = role.model === undefined ? '' : role.model;
  if (typeof provider !== 'string' || typeof model !== 'string') throw new Error('roleBindingPair: provider and model must be strings.');
  if ((provider === '') !== (model === '')) throw new Error('roleBindingPair: choose both provider and model or leave both empty.');
  if (provider !== '' && (!ROLE_IDENT.test(provider) || !ROLE_IDENT.test(model))) {
    throw new Error('roleBindingInvalid: provider and model must be non-empty identifiers without control characters or spaces.');
  }
  const defaultEffort = role.defaultEffort === undefined ? '' : role.defaultEffort;
  if (defaultEffort !== '' && !EFFORT_TIERS.includes(defaultEffort)) throw new Error('roleEffortInvalid: defaultEffort must be empty or one of EFFORT_TIERS.');
  const promptTemplate = role.promptTemplate === undefined ? '' : role.promptTemplate;
  if (typeof promptTemplate !== 'string' || promptTemplate.length > 4000) throw new Error('rolePromptTooLong: promptTemplate must be at most 4000 characters.');
  if (/\p{Cc}/u.test(promptTemplate.replace(/[\r\n\t]/gu, ''))) throw new Error('rolePromptInvalid: promptTemplate must not contain control characters other than line breaks and tabs.');
  const isProtected = role.protected === undefined ? false : role.protected;
  if (typeof isProtected !== 'boolean') throw new Error('roleProtectedInvalid: protected must be a boolean.');
  const result = { id, name, description, defaultGroup, provider, model, defaultEffort, promptTemplate, protected: isProtected, builtIn: isBuiltIn };
  if (defaultTier !== '') result.defaultTier = defaultTier;
  return result;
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

const effortPolicy = validatedLiveField(z.object({
  protectedEfforts: z.array(z.union(EFFORT_TIERS).required()).default(['max']),
  protectedTiers: z.union([z.array(z.union(MODEL_TIERS).required()), z.never()]),
  protectRescueRole: z.boolean().default(true),
  preferHeterogeneousReview: z.boolean().default(true),
}), EFFORT_POLICY_DEFAULTS, validateEffortPolicy);

const modelPoolRow = z.object({
  provider: z.string().pattern(/^[^\p{Cc}]*[^\p{Cc}\s][^\p{Cc}]*$/u).required(),
  model: z.string().pattern(/^[^\p{Cc}]*[^\p{Cc}\s][^\p{Cc}]*$/u).required(),
  tier: z.union(MODEL_TIERS).required(),
  defaultEffort: z.union(['', ...EFFORT_TIERS]).default(''),
  preferred: z.boolean().default(false),
  protected: z.boolean().default(false),
  note: z.string().max(120).default(''),
  costWeight: z.number(),
}).required();

const modelPool = validatedLiveField(
  z.union(['legacy', z.object({
    defaultTier: z.union(MODEL_TIERS).default(MODEL_POOL_DEFAULTS.defaultTier),
    rows: z.array(modelPoolRow).required(),
    paidBeforeFallback: z.boolean().default(false),
  }).required()]),
  'legacy',
  validateModelPool,
);

function validateTeamCardsField(value) {
  // H3: 保存时直接复用 cards.js 完整校验（mode / when / slots / DAG 环 / writeScopes / 重复 ID）。
  return validateTeamCardsConfig(value);
}

const teamCards = validatedLiveField(
  z.union(['defaults', z.object({ cards: z.array(z.any()).required() }).required()]),
  'defaults',
  validateTeamCardsField,
);

const expertRole = z.object({
  id: z.string().pattern(ROLE_ID_PATTERN).required(),
  name: z.string().min(1).max(40).required(),
  description: z.string().max(240).default(''),
  defaultGroup: z.union(EXPERT_ROLE_GROUPS).default('experts'),
  defaultTier: z.union(['', ...MODEL_TIERS]).default(''),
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
  presets: z.array(z.string().pattern(/\S/u).required()).default([]),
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
  modelPool,
  watchdog,
  effortPolicy,
  expertRoles,
  teamCards,
});

/** Cordis uses references; direct callers can pass ordinary config values. */
export function readLive(config, field) {
  const value = config?.[field];
  return typeof value?.get === 'function' ? value.get() : value;
}

/** 解析生效的 preset id 列表：presets 非空数组优先，否则回退单值 preset（默认 standard）。 */
export function readPresets(config) {
  const list = readLive(config, 'presets');
  if (Array.isArray(list)) {
    const cleaned = [...new Set(list.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean))];
    if (cleaned.length > 0) return cleaned;
  }
  const single = readLive(config, 'preset');
  const fallback = typeof single === 'string' && single.trim() !== '' ? single.trim() : 'standard';
  return [fallback];
}

export function readModelGroups(config) {
  const groups = readLive(config, 'modelGroups');
  return groups && typeof groups === 'object' && !Array.isArray(groups) &&
    Array.isArray(groups.executors) && Array.isArray(groups.experts) ? groups : undefined;
}

export function readModelPool(config) {
  const value = readLive(config, 'modelPool');
  if (value === undefined || value === 'legacy') return 'legacy';
  try {
    return freezeTree(structuredClone(validateModelPool(value)));
  } catch {
    return null;
  }
}

export function readTeamCards(config) {
  const value = readLive(config, 'teamCards');
  if (value === undefined || value === 'defaults') return 'defaults';
  try {
    return freezeTree(structuredClone(validateTeamCardsField(value)));
  } catch {
    return null;
  }
}

export function readExecutor(config, groups = readModelGroups(config)) {
  const pool = readModelPool(config);
  if (pool && pool !== 'legacy' && Array.isArray(pool.rows)) {
    const primary = pool.rows.find(row => row.tier === pool.defaultTier) ?? pool.rows[0];
    return {
      provider: primary?.provider ?? '',
      model: primary?.model ?? '',
      reasoningEffort: primary?.defaultEffort ?? '',
    };
  }
  const executor = groups ? groups.executors[0] : readLive(config, 'executor');
  return {
    provider: executor?.provider ?? '',
    model: executor?.model ?? '',
    reasoningEffort: executor?.reasoningEffort ?? (groups ? '' : 'max'),
  };
}

export function executorConfigured(config) {
  const pool = readModelPool(config);
  if (pool === null) return false;
  if (pool !== 'legacy') return pool.rows.length > 0;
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

/** Body, guard and delegation use a single detached policy for the lifetime of a live Agent. */
export function routingSnapshot(config) {
  const modelGroups = readModelGroups(config);
  const modelPool = readModelPool(config);
  const teamCards = readTeamCards(config);
  const experts = modelGroups?.experts ?? readLive(config, 'experts');
  const economyRoutes = readLive(config, 'economyRoutes');
  const resolvedRoles = readExpertRoles(config);
  const resolvedPolicy = readEffortPolicy(config);
  const resolvedWatchdog = readWatchdog(config);
  const cleanEconomyRoutes = Array.isArray(economyRoutes) ? economyRoutes.filter(row =>
    row && typeof row.model === 'string' && row.model !== '',
  ).map(row => ({ provider: typeof row.provider === 'string' ? row.provider : '', model: row.model })) : [];
  const cleanFallbacks = Array.isArray(readLive(config, 'fallbacks')) ? readLive(config, 'fallbacks') : [];
  const snapshot = {
    modelGroups,
    modelPool,
    teamCards,
    executor: readExecutor(config, modelGroups),
    experts: Array.isArray(experts) ? experts : [],
    economyRoutes: cleanEconomyRoutes,
    // 看护（watchdog）会用旧备选链显式改派，那条路径同样经过 guard：不把 alternatives 带进
    // 快照，允许集合就漏掉它们，旧配置会被自己的看护误杀。
    fallbacks: cleanFallbacks,
    texts: config?.texts ?? {},
    guardNativeSubagent: config?.guardNativeSubagent !== false,
    expertRoles: resolvedRoles,
    effortPolicy: resolvedPolicy,
    watchdog: resolvedWatchdog,
  };
  snapshot.revision = computeRoutingRevision({
    modelPool: snapshot.modelPool,
    modelGroups: snapshot.modelGroups,
    executor: snapshot.executor,
    experts: snapshot.experts,
    expertRoles: resolvedRoles,
    effortPolicy: resolvedPolicy,
    watchdog: resolvedWatchdog,
    fallbacks: cleanFallbacks,
    economyRoutes: cleanEconomyRoutes,
    teamCards: snapshot.teamCards,
  });
  return freezeTree(structuredClone(snapshot));
}

/** One ordered mutation per namespace, common to a UI save and the setup tool. */
export function settingOps(fields, values) {
  return fields
    .filter(field => Object.hasOwn(values, field) && values[field] !== undefined)
    .map(field => ({ op: 'set', path: [field], value: values[field] }));
}
