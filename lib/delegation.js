/**
 * dsh-swarm-system / delegation.js —— 统一委派入口 `delegate_task`。
 *
 * ## 为什么是"再调一次原生 subagent"，而不是自己创建子代
 *
 * 原生的创建校验（allowlist / LLM preflight / permission / depth / persona / toolFilter）
 * 全部发生在 `@deepseek-ai/dsh-tool-subagent` 的 `execute` 内部，**在创建孩子之前**
 * （0.2.2：`dsh-tool-subagent/lib/index.js` 的 `subagent` 工具定义里，`execute(args, exec)`
 * 先读 policy、再 assert 允许路由、再 preflight、最后才 `ctx.subagents.startActivation(...)`）。
 * 绕过它去 `subagents.startActivation(...)` 就等于同时绕过授权与预检——那正是本模块**不能**做的事。
 *
 * 所以本工具只做两件事：**改参数** + **经公开 `ctx.tools.execute` 发起一次真正的原生调用**。
 *
 * ## 0.2.2 的四个契约（都已在本机安装版源码确认，别按 0.2.1 的记忆改）
 *
 * 1. **工具执行 API 是批量签名**（0.2.2 起的硬变更）：`ctx.tools.execute(input)`，
 *    `input = {calls:[{id,name,arguments}], signal, agent?, toolSet?, log?, maxParallelToolCalls?}`
 *    （`dsh-tools/lib/pipeline.js` 的 `executeToolBatch` 解构即证）。返回
 *    `{results:[{callId,result}], additionalContexts, concluded}`；
 *    `arguments` 必须是 **JSON 文本**（pipeline 里 `parseArguments` 会 `JSON.parse`），
 *    单次调用就是"只含一个 call 的批量"。
 * 2. **没有 `parent` / `rootCallId` 通道**：批量 API 不暴露它们，`exec` 里也没有 turn/step。
 *    因此嵌套调用在事件归属上与顶层调用无法区分（`parent` 现在只有 PTC 内部用）。
 *    本模块**不传 `log`**：0.2.1 的 `execute` 同样不写 `tool/call`/`tool/result`，不传才与旧行为一致。
 * 3. **body 的返回值一律被当成"成功 value"**（`dsh-tools/lib/pipeline.js` 的
 *    `createSuccessResult` / `normalizeDispatchResult`）：直接 return 一个 `isError:true` 的结果
 *    **不会**变成错误——外层仍是成功。所以取到的 result `isError` 时必须**抛 Error**，
 *    由外层统一 materialize 成失败结果。
 * 4. **同层同名注册会冲突**：所以本工具叫 `delegate_task`，不叫 `subagent`，也不能去 shadow 它。
 *
 * @module dsh-swarm-system/delegation
 */
import {
  checkProtection,
  composeRolePrompt,
  DELEGATE_TOOL_NAME,
  classifyExplicitRoute,
  freeChildName,
  modeForRoute,
  resolveCallerRole,
  resolveDelegationArgs,
  resolveUnifiedDelegation,
  resolveRoleSpec,
  routeInConfiguration,
  routeKey,
  routeRowEfforts,
  validateAllowProtected,
} from './policy.js';
import { DEFAULT_EXPERT_ROLES, readEffortPolicy } from './config.js';
import {
  computePlanHash,
  requestProtectedDispatchApproval,
  verifyAndConsumeApprovalRef,
} from './approval.js';

/** 子调用 callId 的后缀：既能被日志一眼认出，又不会和原生 callId 撞（原生用随机 id）。 */
const NESTED_CALL_SUFFIX = ':delegate';

/** 子调用固定走原生 `subagent` 工具名。 */
const NESTED_TOOL_NAME = 'subagent';

/**
 * 宿主拒绝显式路由时的追加提示：这是"宿主授权表没配置"的典型症状，不给出路模型只会重试。
 * 与原生错误同语言（英文），并点名两个修复入口。
 */
const SESSION_ROUTE_HINT =
  'hint: enable the host subagent model selection setting and add this route to its `allowedModels`, ' +
  'or run `configure_swarm_system` (or follow the README two-step configuration) to write both the plugin config and the host authorization.';

/** 结构化错误：消息给人看，附带字段给程序判断（activationCount 恒为 0：都在派发前抛）。 */
function structuredError(message, fields) {
  return Object.assign(new Error(message), fields);
}

/** 目标路由在 modelGroups 中显式配置的档位（legacy 无分组时不算，交给模型默认）。 */
function rowEffortForRoute(modelGroups, route) {
  const groups = modelGroups !== null && typeof modelGroups === 'object' && !Array.isArray(modelGroups)
    && Array.isArray(modelGroups.executors) && Array.isArray(modelGroups.experts) ? modelGroups : undefined;
  if (!groups || !route) return undefined;
  const key = routeKey(route);
  const row = [...groups.experts, ...groups.executors]
    .find(item => item !== null && typeof item === 'object' && routeKey(item) === key);
  return typeof row?.reasoningEffort === 'string' && row.reasoningEffort !== '' ? row.reasoningEffort : undefined;
}

/**
 * 从宿主回执里提取**可核实**的已观察模型；证据不足一律 'unknown'。
 * 只有回执自身携带可信的非空 `provider` 与 `model` 字符串（且不是错误结果）才算数；
 * 请求路由、childId、name 都不能冒充 observedModel。
 */
export function extractObservedModel(receipt) {
  if (receipt === null || typeof receipt !== 'object' || receipt.isError === true) return 'unknown';
  const provider = typeof receipt.provider === 'string' ? receipt.provider : '';
  const model = typeof receipt.model === 'string' ? receipt.model : '';
  return provider !== '' && model !== '' ? `${provider}:${model}` : 'unknown';
}

/**
 * 宿主 llm 目录的异步核对：只有 `listModels` 明确返回数组时才判定目标模型存在与档位受支持。
 * 服务缺失、抛错或返回非数组一律跳过，交给宿主自身校验兜底——绝不因此伪造 `catalogKnown: true`。
 */
function normalizeEffortIds(list) {
  return list
    .map(item => (typeof item === 'string' ? item : (item !== null && typeof item === 'object' ? item.id : undefined)))
    .filter(id => typeof id === 'string' && id !== '');
}

function catalogSupportedEfforts(entry) {
  const top = Array.isArray(entry.reasoningEfforts) ? normalizeEffortIds(entry.reasoningEfforts) : undefined;
  const nested = Array.isArray(entry.reasoning?.efforts) ? normalizeEffortIds(entry.reasoning.efforts) : undefined;
  if (top !== undefined) {
    if (top.length > 0) return top;
    // 显式空数组（或只含畸形项）不遮蔽有效的嵌套列表；两者都空时仍按空列表拒绝档位。
    return nested !== undefined && nested.length > 0 ? nested : [];
  }
  return nested;
}

async function verifyCatalogModels(service, pair, effort, signal) {
  if (!pair || service === undefined || service === null || typeof service.listModels !== 'function') return;
  let models;
  try { models = await service.listModels(pair.provider, signal); } catch { return; }
  if (!Array.isArray(models)) return;
  const entry = models.find(item => item !== null && typeof item === 'object' && item.id === pair.model);
  if (entry === undefined) {
    throw structuredError('Delegation was refused: target model is not in the host catalog', {
      code: 'model_unavailable', reason: 'target model is not in the host catalog', activationCount: 0,
    });
  }
  const supported = catalogSupportedEfforts(entry);
  if (typeof effort === 'string' && effort !== '' && supported !== undefined && !supported.includes(effort)) {
    throw structuredError(
      `Delegation was refused: target model does not support reasoning effort "${effort}"`,
      {
        code: 'effort_unsupported',
        reason: `target model does not support reasoning effort "${effort}"`,
        supportedEfforts: [...supported],
        activationCount: 0,
      },
    );
  }
}

/** 宿主拒绝未授权路由的文案：0.2.2 用旧句，0.3.0 改了措辞，两种都要认。 */
function isRouteRefusal(text) {
  return text.includes('is not allowed for this Session') ||
    text.includes('is not allowed by the current subagent model selection setting');
}

/**
 * 从原生 `subagent` 的工具定义深拷贝参数 schema。
 *
 * **必须是"每次安装时从本轮 native 定义取"**，不能把 schema 写死在源码里：native 定义
 * 会随 DSH 升级增删参数，写死就等于把新参数悄悄丢掉。`parameters` 是结构化 JSON Schema
 * （普通对象），可安全深拷贝。
 *
 * @param nativeDefinition - 本会话可见的原生 subagent 工具定义。
 * @returns 参数 schema 深拷贝。
 */
export function cloneNativeParameters(nativeDefinition) {
  const parameters = nativeDefinition?.parameters;
  if (parameters === undefined || parameters === null || typeof parameters !== 'object') {
    throw new Error('delegate_task: the native `subagent` definition exposes no parameters to clone');
  }
  return structuredClone(parameters);
}

/**
 * 检查本会话是否具备"能选模的委派能力"：原生 subagent 可见 + 参数里真的有 provider/model。
 * 缺任一项就不装 `delegate_task`——装了也是个只会失败的入口。
 *
 * **判据读 `parameters.properties`，不是 `parameters` 顶层**：宿主 `defineTool` 交付的是
 * JSON Schema（`{type:'object', properties:{…}, required:[…]}`）。2026-10-05 真实宿主实测：
 * `hasTopLevelProvider=false` / `hasPropertiesProvider=true`；读顶层会恒为 false，于是本函数
 * 永远返回 undefined、整条安装路径静默跳过（四个工具一个都不出现）。
 *
 * **0.2.2 复验（2026-11-10）**：`provider`/`model` 参数只在 `dsh-tool-subagent` 的
 * `modelSelection:true` 时才加入 schema（Config 默认 false）。Desktop/Web preset 为 spawn
 * 启用该开关，所以本机判据仍然成立；但它是**弱判据**——换了 `toolName` 或关掉
 * `modelSelection` 的部署里会判不出，那时宁可不装。
 *
 * @param tools - 工具注册表（ctx.tools）。
 * @param scope - 观看作用域：**传 agent 对象本身**。宿主自己的调用范式就是这样
 *   （`dsh-tool-subagent/lib/index.js` 的系统提示段也写 `ctx.tools.get(tool.name, context.scope)`）。
 * @returns 原生定义或 undefined。
 */
export function findNativeSubagent(tools, scope) {
  const definition = tools.get?.(NESTED_TOOL_NAME, scope);
  if (definition === undefined) return undefined;
  const properties = definition.parameters?.properties;
  const hasRouteParams = properties?.provider !== undefined && properties?.model !== undefined;
  return hasRouteParams ? definition : undefined;
}

/**
 * 组装嵌套调用要用的批量输入。**纯计算**，便于单测。
 *
 * 0.2.2 只认批量形状：`calls[].arguments` 是 JSON 文本，返回结果按 `callId` 对回。
 * 步骤准入句柄只在存在时透传：0.3.0 用 `toolStep`，旧宿主用 `toolSet`（`toolSet.view(scope)`
 * 在 scope 不匹配时返回空 Map，所以 `agent` 必须是本步 resolve 时的同一个 agent 对象）。
 *
 * @param outerExec - 外层（delegate_task 自己的）exec。
 * @param newArgs - 已解析好的子代参数。
 * @returns `ToolBatchInput` 片段（可直接交给 `ctx.tools.execute`）。
 */
export function buildNestedCall(outerExec, newArgs) {
  const has = value => value !== undefined && value !== null;
  const admission = has(outerExec.toolStep)
    ? { toolStep: outerExec.toolStep }
    : has(outerExec.toolSet)
      ? { toolSet: outerExec.toolSet }
      : {};
  // 最终转发边界：控制字段一律剥离，替身 ticket 或带多余键的 legacy 参数也不能漏给原生 subagent。
  const forwarded = { ...(newArgs !== null && typeof newArgs === 'object' ? newArgs : {}) };
  delete forwarded.role;
  delete forwarded.allow_protected;
  delete forwarded.tier;
  delete forwarded.approvalRef;
  delete forwarded.approvalTasks;
  return {
    calls: [
      {
        id: `${outerExec.callId}${NESTED_CALL_SUFFIX}`,
        name: NESTED_TOOL_NAME,
        arguments: JSON.stringify(forwarded),
      },
    ],
    agent: outerExec.agent,
    signal: outerExec.signal,
    ...admission,
  };
}

/** 统一模型池三态判定：null（损坏）→ invalid；undefined/'legacy' → legacy；带 rows 数组的对象 → unified。 */
function classifyModelPool(modelPool) {
  if (modelPool === null) return 'invalid';
  if (modelPool === undefined || modelPool === 'legacy') return 'legacy';
  if (typeof modelPool === 'object' && Array.isArray(modelPool.rows)) return 'unified';
  return 'invalid';
}

/** 从配额/看护快照里安全抽取 profile 映射；任何缺失或畸形一律 undefined，绝不回传整份快照（避免密钥等字段外泄）。 */
function safeProfileMapOf(snapshot) {
  if (snapshot === null || typeof snapshot !== 'object') return undefined;
  const profiles = snapshot.profiles;
  if (profiles instanceof Map) return profiles;
  if (profiles !== null && typeof profiles === 'object' && !Array.isArray(profiles)) return profiles;
  return undefined;
}

/** 当前上下文是否具备弹窗审批能力（只探测能力，不伪造授权）。 */
function hasQuestionService(ctx) {
  try {
    const direct = ctx?.userQuestions;
    if (direct !== undefined && direct !== null && typeof direct.ask === 'function') return true;
    const viaGet = typeof ctx?.get === 'function' ? ctx.get('userQuestions') : undefined;
    return viaGet !== undefined && viaGet !== null && typeof viaGet.ask === 'function';
  } catch {
    return false;
  }
}

/**
 * 把「本次派发」映射成可核验的任务计划项（与 approval.js 的 canonicalizePlanItems 同字段口径）。
 * 显式 approvalTasks 优先；否则从 approvalRef.taskIds/taskRevisions 还原，并绑定当前解析出的路由/角色/档位。
 */
function approvalTasksFromRequest(incoming, unified) {
  if (Array.isArray(incoming?.approvalTasks) && incoming.approvalTasks.length > 0) return incoming.approvalTasks;
  const ref = incoming?.approvalRef;
  if (ref === null || typeof ref !== 'object') return undefined;
  if (!Array.isArray(ref.taskIds) || ref.taskRevisions === null || typeof ref.taskRevisions !== 'object') return undefined;
  const tasks = [];
  for (const taskId of ref.taskIds) {
    const revision = ref.taskRevisions[taskId];
    if (typeof taskId !== 'string' || taskId === '' || !Number.isInteger(revision) || revision < 0) return undefined;
    tasks.push({
      taskId,
      revision,
      provider: unified?.route?.provider,
      model: unified?.route?.model,
      role: unified?.role ?? null,
      reasoningEffort: unified?.requestedEffort ?? null,
      writeScopes: [],
    });
  }
  return tasks.length > 0 ? tasks : undefined;
}

/** 把统一流水线的结构化拒绝翻译成带 activationCount: 0 的异常（文案与 legacy 路径保持同风格）。 */
function throwUnifiedRefusal(unified, { role } = {}) {
  const error = unified?.error ?? {};
  const code = error.code ?? 'protected';
  const reason = error.reason ?? code;
  const reasons = Array.isArray(error.reasons)
    ? error.reasons
    : (Array.isArray(unified?.reasons) ? unified.reasons : []);
  const base = {
    code,
    reason,
    activationCount: 0,
    routeSource: unified?.routeSource,
    requestedEffort: unified?.requestedEffort,
    appliedEffort: unified?.appliedEffort,
  };
  if (code === 'protected') {
    const pairLabel = unified?.route?.provider && unified?.route?.model
      ? ` for ${unified.route.provider}:${unified.route.model}` : '';
    throw structuredError(
      `Delegation was refused: protected (${reasons.join(', ') || 'policy_invalid'})${pairLabel}. `
      + 'Pass `allow_protected: true` explicitly to release this protected first dispatch, '
      + 'or lower the requested effort / choose an unprotected role or model.',
      { ...base, effectiveProtected: true, reasons, requestedTier: unified?.requestedTier },
    );
  }
  if (code === 'route_not_configured') {
    throw structuredError(
      'This model is not in your delegation model list. Add it under Plugins → Subagent model settings, '
      + 'or pick one of the configured models. Delegation only uses models the user selected there.'
      + (role ? ` (role: ${role.id})` : ''),
      { ...base },
    );
  }
  if (code === 'host_not_authorized' || code === 'host_auth_unknown') {
    throw structuredError(`Delegation was refused: ${reason} (${code}). ${SESSION_ROUTE_HINT}`, { ...base });
  }
  if (code === 'tier_unconfigured') {
    throw structuredError(
      `delegate_task: the requested tier ${JSON.stringify(unified?.requestedTier ?? '')} is not configured in the model pool list. `
      + 'Configure that tier in the plugin settings or choose a configured tier.',
      { ...base, requestedTier: unified?.requestedTier ?? null, resolvedTier: unified?.resolvedTier ?? null },
    );
  }
  if (code === 'role_invalid' || code === 'roles_invalid' || code === 'CLARIFICATION_REQUIRED') {
    const choices = Array.isArray(unified?.clarification?.choices)
      ? unified.clarification.choices
      : (Array.isArray(error.choices) ? error.choices : []);
    throw structuredError(
      `delegate_task could not resolve role (${reason}). Available roles: ${choices.length > 0 ? choices.join(', ') : '(none)'}. `
      + 'Pass a configured role id or omit `role`.',
      { ...base, fields: ['role'], choices },
    );
  }
  if (code === 'snapshot_drifted') {
    throw structuredError(
      'Delegation stopped: the routing snapshot changed after it was loaded (snapshot_drifted). '
      + 'Retry the delegation with the current settings.',
      { ...base },
    );
  }
  if (code === 'route_invalid') {
    throw structuredError('To select a model, provide both its provider and model.', { ...base });
  }
  throw structuredError(`Delegation was refused: ${reason}`, { ...base });
}

/** 看护分档到统一池档位的本地映射（仅用于 watchdog 的策略分档，不参与授权）。 */
const UNIFIED_WATCHDOG_TIER = Object.freeze({
  fast: 'executor', work: 'executor', check: 'expert', think: 'expert', rescue: 'rescue',
});

/**
 * 统一模型池（5 档）委派路径：
 * resolveUnifiedDelegation 负责路由/档位/四轴保护/配额硬拒；这里负责审批引用校验与一次性消费、
 * 控制字段剥离、看护登记、诚实归因日志与 strike 记账。返回值与 legacy 路径一致：原生回执原样返回。
 */
async function executeUnifiedDelegation(deps) {
  const {
    ctx, exec, incoming, role, allow, routingPolicy, currentRoute, mode,
    executor, experts, modelGroups, expertRoles, effortPolicy, availability,
    revision, currentRevision, watchdog, logger, handedNames, catalog,
    modelPool, teamCards, authorizationView, profileMap, quotaBoardSnapshot,
    readQuotaSnapshot, approvalLedger, strikeTracker, nowMs,
  } = deps;
  const now = typeof nowMs === 'function' ? nowMs() : (typeof nowMs === 'number' ? nowMs : Date.now());

  const assertRevision = () => {
    if (typeof currentRevision !== 'function' || typeof revision !== 'string' || revision === '') return;
    let current;
    try { current = currentRevision(); } catch { current = undefined; }
    if (current !== revision) {
      throw structuredError(
        'Delegation stopped: the routing snapshot changed after it was loaded (snapshot_drifted). '
        + 'Retry the delegation with the current settings.',
        { code: 'snapshot_drifted', reason: 'revision_changed', activationCount: 0 },
      );
    }
  };
  assertRevision();

  // 安全读取最新配额档案：任何读取异常/畸形都降级 undefined（绝不抛出，也不把原对象当 profileMap 传下去）。
  let freshProfiles;
  if (typeof readQuotaSnapshot === 'function') {
    try {
      let snapshot = readQuotaSnapshot();
      if (snapshot !== null && typeof snapshot === 'object' && typeof snapshot.then === 'function') snapshot = await snapshot;
      freshProfiles = safeProfileMapOf(snapshot);
    } catch {
      freshProfiles = undefined;
    }
  }
  const boardProfiles = safeProfileMapOf(quotaBoardSnapshot);
  const effectiveProfileMap = profileMap !== undefined
    ? profileMap
    : (freshProfiles !== undefined ? freshProfiles : boardProfiles);

  // 不给 resolveUnifiedDelegation 传 revision 字段：漂移由本模块用 revision/currentRevision() 亲自校验并抛 snapshot_drifted。
  const snapshot = {
    modelPool,
    modelGroups: modelGroups ?? 'legacy',
    executor,
    experts: Array.isArray(experts) ? experts : [],
    teamCards: teamCards ?? 'defaults',
    fallbacks: routingPolicy.fallbacks,
    economyRoutes: routingPolicy.economyRoutes,
    expertRoles,
    effortPolicy,
  };
  const resolveOptions = {
    nowMs: now,
    mode,
    route: currentRoute,
    routingPolicy,
    availabilitySnapshot: availability,
    authorizationView,
    profileMap: effectiveProfileMap,
  };
  const allowStrict = allow.allowProtected === true;
  let unified = resolveUnifiedDelegation({ ...incoming, allow_protected: allowStrict }, snapshot, resolveOptions);

  const requireLedger = () => {
    if (approvalLedger === null || typeof approvalLedger !== 'object'
      || typeof approvalLedger.getIssued !== 'function'
      || typeof approvalLedger.consume !== 'function'
      || typeof approvalLedger.has !== 'function') {
      throw structuredError(
        'Delegation was refused: approvalRef was provided but no approval ledger is available to verify it.',
        { code: 'approval_unavailable', reason: 'approval_ledger_missing', activationCount: 0 },
      );
    }
  };

  if (!unified.ok && unified.error?.code === 'protected') {
    if (incoming.approvalRef !== undefined) {
      // 一次性 approvalRef 路径：校验并消费后以 allow_protected:true 重解一次（重放/过期/不匹配一律拒绝且零激活）。
      requireLedger();
      const tasks = approvalTasksFromRequest(incoming, unified);
      if (tasks === undefined) {
        throw structuredError(
          'Delegation was refused: approvalRef does not carry a verifiable task plan for this dispatch.',
          { code: 'APPROVAL_MISMATCH', reason: 'approval plan items cannot be reconstructed', activationCount: 0 },
        );
      }
      const verified = verifyAndConsumeApprovalRef({
        approvalRef: incoming.approvalRef,
        selectedTasks: tasks,
        planHash: computePlanHash(tasks),
        ledger: approvalLedger,
        nowMs: now,
      });
      if (!verified.ok) {
        throw structuredError(
          `Delegation was refused: approvalRef was rejected (${verified.code ?? 'APPROVAL_MISMATCH'}): ${verified.error ?? 'invalid approval reference'}`,
          { code: verified.code ?? 'APPROVAL_MISMATCH', approvalCode: verified.code, reason: verified.error, activationCount: 0 },
        );
      }
      unified = resolveUnifiedDelegation({ ...incoming, allow_protected: true }, snapshot, resolveOptions);
    } else if (approvalLedger && typeof approvalLedger.issue === 'function' && hasQuestionService(ctx)) {
      // 弹窗单次授权路径：只有用户点确认才签发 approvalRef，随后一次性消费。
      const callTag = typeof exec?.callId === 'string' && exec.callId !== '' ? exec.callId : 'delegate';
      const tasks = [{
        taskId: `${callTag}:dispatch`,
        revision: 0,
        provider: unified.route?.provider,
        model: unified.route?.model,
        role: unified.role ?? null,
        reasoningEffort: unified.requestedEffort ?? null,
        writeScopes: [],
      }];
      const planHash = computePlanHash(tasks);
      const decision = await requestProtectedDispatchApproval(ctx, {
        reasons: Array.isArray(unified.reasons) ? unified.reasons : [],
        routeLabel: `${unified.route?.provider ?? '?'}:${unified.route?.model ?? '?'}`,
        selectedTasks: tasks,
        planHash,
        ledger: approvalLedger,
        nowMs: now,
      });
      if (decision === null || typeof decision !== 'object' || decision.ok !== true || decision.approvalRef === undefined) {
        const code = decision?.code ?? 'USER_CANCELLED';
        throw structuredError(
          `Delegation was refused: protected (${(unified.reasons ?? []).join(', ') || 'protected'}) and the dispatch was not approved (${code}).`,
          { code, effectiveProtected: true, reasons: unified.reasons ?? [], activationCount: 0 },
        );
      }
      const verified = verifyAndConsumeApprovalRef({
        approvalRef: decision.approvalRef,
        selectedTasks: tasks,
        planHash,
        ledger: approvalLedger,
        nowMs: now,
      });
      if (!verified.ok) {
        throw structuredError(
          `Delegation was refused: approval was granted but its reference could not be verified (${verified.code ?? 'APPROVAL_MISMATCH'}): ${verified.error ?? ''}`,
          { code: verified.code ?? 'APPROVAL_MISMATCH', reason: verified.error, activationCount: 0 },
        );
      }
      unified = resolveUnifiedDelegation({ ...incoming, allow_protected: true }, snapshot, resolveOptions);
    } else {
      throwUnifiedRefusal(unified, { role });
    }
  } else if (unified.ok && incoming.approvalRef !== undefined) {
    // 非受保护派发也校验并一次性消费所带的 approvalRef（重放/不匹配拒绝）。
    requireLedger();
    const tasks = approvalTasksFromRequest(incoming, unified);
    if (tasks === undefined) {
      throw structuredError(
        'Delegation was refused: approvalRef does not carry a verifiable task plan for this dispatch.',
        { code: 'APPROVAL_MISMATCH', reason: 'approval plan items cannot be reconstructed', activationCount: 0 },
      );
    }
    const verified = verifyAndConsumeApprovalRef({
      approvalRef: incoming.approvalRef,
      selectedTasks: tasks,
      planHash: computePlanHash(tasks),
      ledger: approvalLedger,
      nowMs: now,
    });
    if (!verified.ok) {
      throw structuredError(
        `Delegation was refused: approvalRef was rejected (${verified.code ?? 'APPROVAL_MISMATCH'}): ${verified.error ?? 'invalid approval reference'}`,
        { code: verified.code ?? 'APPROVAL_MISMATCH', approvalCode: verified.code, reason: verified.error, activationCount: 0 },
      );
    }
  }
  if (!unified.ok) throwUnifiedRefusal(unified, { role });

  const route = unified.route ?? { provider: '', model: '' };
  const pair = typeof route.provider === 'string' && route.provider !== ''
      && typeof route.model === 'string' && route.model !== ''
    ? { provider: route.provider, model: route.model }
    : undefined;

  // 控制字段绝不转发给原生 subagent。
  const forwardArgs = { ...incoming };
  delete forwardArgs.role;
  delete forwardArgs.allow_protected;
  delete forwardArgs.tier;
  delete forwardArgs.approvalRef;
  delete forwardArgs.approvalTasks;
  delete forwardArgs.taskId;
  delete forwardArgs.taskKey;
  delete forwardArgs.name;
  if (pair) {
    forwardArgs.provider = pair.provider;
    forwardArgs.model = pair.model;
  }
  if (typeof unified.appliedEffort === 'string' && unified.appliedEffort !== '') {
    forwardArgs.reasoning_effort = unified.appliedEffort;
  } else {
    delete forwardArgs.reasoning_effort;
  }
  if (role) forwardArgs.prompt = composeRolePrompt(forwardArgs.prompt, role, { effort: unified.appliedEffort });

  // 宿主目录异步核对（与 legacy 同判据；不可用时不伪造 catalogKnown）。
  if (pair) {
    let catalogService = catalog;
    if (catalogService === undefined || catalogService === null) {
      try { catalogService = typeof ctx?.get === 'function' ? ctx.get('llm') : undefined; }
      catch { catalogService = undefined; }
    }
    await verifyCatalogModels(catalogService, pair, forwardArgs.reasoning_effort, exec.signal);
  }

  assertRevision();
  if (unified.availabilityAllUnavailable === true) {
    logger?.warn?.('dsh-swarm-system: delegate_task all candidates marked unavailable, falling back to config order');
  }

  const effectiveProtected = unified.effectiveProtected === true;
  const protectedBypassed = unified.released === true;
  const routeSource = unified.routeSource ?? 'legacy';
  const childRoute = pair ?? route;
  const tierClass = role?.id === 'rescue' || unified.resolvedTier === 'rescue'
    ? 'rescue'
    : (UNIFIED_WATCHDOG_TIER[unified.resolvedTier] ?? 'rescue');
  const requestedModel = pair ? `${pair.provider}:${pair.model}` : 'unknown';
  const meta = {
    role,
    roleId: role?.id,
    protected: effectiveProtected,
    effectiveProtected,
    reasons: Array.isArray(unified.reasons) ? unified.reasons : [],
    routeSource,
    requestedEffort: unified.requestedEffort,
    appliedEffort: unified.appliedEffort,
    protectedBypassed,
    revision: typeof revision === 'string' && revision !== '' ? revision : undefined,
    modelTier: unified.resolvedTier,
    selectionSource: unified.selectionSource,
    poolSource: unified.poolSource,
    pooled: true,
    heterogeneousReview: unified.heterogeneousReview,
    heterogeneousReason: unified.heterogeneousReason,
  };

  const callTag = typeof exec?.callId === 'string' && exec.callId !== '' ? exec.callId : 'delegate';
  const taskKey = typeof incoming.taskKey === 'string' && incoming.taskKey !== ''
    ? incoming.taskKey
    : (typeof incoming.taskId === 'string' && incoming.taskId !== ''
      ? incoming.taskId
      : `${exec?.agent?.id ?? 'agent'}:${routeKey(childRoute)}:${role?.id ?? 'none'}`);
  const recordStrike = (attempt, outcome, detail) => {
    if (strikeTracker === null || typeof strikeTracker !== 'object' || typeof strikeTracker.record !== 'function') return;
    try {
      const summary = strikeTracker.record({
        taskKey,
        attemptId: `${callTag}:${attempt}`,
        outcome,
        provider: childRoute.provider,
        model: childRoute.model,
        tier: unified.resolvedTier,
        roleId: role?.id,
        errorSignature: typeof detail === 'string' ? detail.slice(0, 240) : undefined,
        timestampMs: Date.now(),
      });
      logger?.warn?.('dsh-swarm-system: strike tracker ' + JSON.stringify({
        taskKey,
        attemptId: `${callTag}:${attempt}`,
        outcome,
        strikeCount: summary?.strikeCount ?? 0,
        escalated: summary?.escalated === true,
        pendingReconciliationCount: summary?.pendingReconciliationCount ?? 0,
      }));
    } catch {
      // 记账失败绝不阻断派发本身。
    }
  };

  const childProvider = typeof childRoute?.provider === 'string' ? childRoute.provider : '';
  const childModel = typeof childRoute?.model === 'string' ? childRoute.model : '';
  let ticket;
  let receipt;
  const beginWatchdog = (name) => {
    try { ticket = watchdog?.begin({ ...forwardArgs, name }, childRoute, tierClass, exec, meta); }
    catch { ticket = undefined; logger?.warn?.('dsh-swarm-system: monitoring could not start'); }
  };
  try {
    const taken = takenChildNames(ctx, exec.agent);
    for (const name of handedNames) taken.add(name);
    let childName = freeChildName({ provider: childProvider, model: childModel, taken });
    beginWatchdog(childName);
    for (let attempt = 0; ; attempt += 1) {
      for (const name of handedNames) taken.add(name);
      assertRevision();
      const nested = buildNestedCall(exec, {
        ...(ticket?.args ?? forwardArgs),
        name: childName,
      });
      let batch;
      try {
        batch = await ctx.tools.execute(nested);
      } catch (error) {
        recordStrike(
          attempt,
          exec.signal?.aborted ? 'indeterminate'
            : (/time(?:d)?\s*out|timeout|deadline/i.test(String(error?.message ?? error)) ? 'timeout' : 'no_receipt'),
          String(error?.message ?? error),
        );
        throw new Error('Delegation could not start. Check the subagent panel before trying again.');
      }
      const inner = resultOfNestedCall(batch, nested.calls[0].id);
      if (inner === undefined) {
        recordStrike(attempt, 'no_receipt', 'no confirmation returned');
        throw new Error('Delegation returned no confirmation. Check the subagent panel before trying again.');
      }
      if (inner.isError === true) {
        const detail = describeInnerFailure(inner);
        if (attempt < 2 && /is already used/iu.test(detail)) {
          if (ticket !== undefined) {
            try { watchdog?.finish(ticket, undefined); }
            catch { logger?.warn?.('dsh-swarm-system: monitoring could not confirm the start'); }
            ticket = undefined;
          }
          taken.add(childName);
          for (const name of handedNames) taken.add(name);
          childName = freeChildName({ provider: childProvider, model: childModel, taken });
          assertRevision();
          beginWatchdog(childName);
          continue;
        }
        recordStrike(
          attempt,
          exec.signal?.aborted ? 'indeterminate'
            : (/time(?:d)?\s*out|timeout|deadline/i.test(detail) ? 'timeout' : 'confirmed_failed'),
          detail,
        );
        if (isRouteRefusal(detail)) {
          throw new Error('This model is not allowed for the current conversation. Check the subagent settings and start a new conversation.');
        }
        throw new Error(/does not support reasoning effort/i.test(detail)
          ? `Delegation was refused: ${detail}\nhint: omit \`reasoning_effort\` to use the model default, or pass an id that \`list_subagent_models\` lists for that model.`
          : `Delegation was refused: ${detail}`);
      }
      handedNames.add(childName);
      receipt = inner.value;
      const observedModel = extractObservedModel(receipt);
      const modelApplied = observedModel === 'unknown' ? 'unknown' : observedModel;
      logger?.info?.('dsh-swarm-system: delegate_task attribution ' + JSON.stringify({
        routeSource,
        selectionSource: unified.selectionSource,
        poolSource: unified.poolSource,
        roleId: role?.id,
        childId: receipt?.agentId ?? receipt?.name,
        requestedModel,
        requestedTier: unified.resolvedTier,
        observedModel,
        modelApplied,
        requestedEffort: unified.requestedEffort,
        appliedEffort: unified.appliedEffort,
        protectedBypassed,
      }));
      for (const context of inner.additionalContexts ?? []) exec.deferContext(context);
      if (inner.concludesTurn === true) exec.concludeTurn();
      return receipt;
    }
  } finally {
    if (ticket !== undefined) {
      try { watchdog?.finish(ticket, receipt); }
      catch { logger?.warn?.('dsh-swarm-system: monitoring could not confirm the start'); }
    }
  }
}

/**
 * 从批量结果里取本次子调用的 result。找不到返回 undefined（调用方必须当失败处理）。
 * @param batch - `ctx.tools.execute` 的返回值。
 * @param callId - 本模块派生的子调用 id。
 * @returns 子调用的 result 快照或 undefined。
 */
export function resultOfNestedCall(batch, callId) {
  const results = batch?.results;
  if (!Array.isArray(results)) return undefined;
  return results.find((entry) => entry?.callId === callId)?.result;
}

/**
 * 读父会话里已经被占用的子代名字。
 *
 * 名字是宿主的判重键（同一父会话下不得重名），而我们的名字只由路由决定，所以派活前必须先看谁被占了。
 * 数据来自宿主自己登记的 `subagentCatalog` 投影——它就是父会话直接子代的目录，条目里带 `name`。
 * 读不到（服务缺失、投影未注册、测试替身）时返回空集合，退回"撞名再重试"的老路，不阻断委派。
 *
 * @param ctx - agent 自己的上下文（服务都从这里取）。
 * @param agent - 执行本次委派的顶层 agent（投影按它的 session 读）。
 * @returns 已占用的名字集合（可能为空）。
 */
function takenChildNames(ctx, agent) {
  const names = new Set();
  try {
    const projections = ctx?.get?.('sessionProjections');
    const session = agent?.session;
    if (session === undefined || session === null) return names;
    const read = typeof projections?.getProjections === 'function'
      ? projections.getProjections(session, ['subagentCatalog'])
      : typeof projections?.snapshot === 'function'
        ? projections.snapshot(session, ['subagentCatalog'])
        : undefined;
    if (read === undefined) return names;
    const entries = read?.values?.subagentCatalog;
    if (!Array.isArray(entries)) return names;
    for (const entry of entries) {
      const name = typeof entry?.name === 'string' ? entry.name : '';
      if (name !== '') names.add(name);
    }
  } catch {
    // 投影读失败不该让委派失败：宿主的撞名拒绝仍是最后一道防线。
  }
  return names;
}

/**
 * 把子的失败结果转成一段**可读诊断**（保留原始信息，不吞）。
 * @param inner - 原生调用返回的结果快照。
 * @returns 错误文本。
 */
export function describeInnerFailure(inner) {
  const parts = [];
  const message = inner?.error?.message;
  if (typeof message === 'string' && message !== '') parts.push(message);
  const info = inner?.error?.info;
  if (info !== undefined && info !== null) {
    try {
      parts.push(typeof info === 'string' ? info : JSON.stringify(info));
    } catch {
      parts.push('[unserializable error.info]');
    }
  }
  const content = Array.isArray(inner?.content) ? inner.content : [];
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text !== '') parts.push(block.text);
  }
  if (parts.length === 0) parts.push('the nested subagent call failed without a diagnostic');
  const text = parts.join('\n');
  // 宿主对"未授权路由"的拒绝是 0.2.x 最常见的失败；原样返回会让模型只是重试，补一句修复入口。
  if (isRouteRefusal(text)) return `${text}\n${SESSION_ROUTE_HINT}`;
  return text;
}

/**
 * 把批量执行器抛出的内部错误转成可读诊断。
 *
 * 0.2.2 的 `executeToolBatch` 只把**调度器内部失败**包成 `ToolBatchExecutionError`，
 * message 固定是 "Tool batch execution failed"，根因在 `cause` 里——不把 cause 带出来，
 * 模型就只会看到那句通用文案。
 * @param error - 抛出的错误。
 * @returns 诊断文本。
 */
export function describeBatchFailure(error) {
  const parts = [String(error?.message ?? error)];
  let cause = error?.cause;
  for (let depth = 0; cause !== undefined && cause !== null && depth < 3; depth += 1) {
    const message = typeof cause?.message === 'string' ? cause.message : String(cause);
    if (message !== '') parts.push(`caused by: ${message}`);
    cause = cause?.cause;
  }
  return parts.join('\n');
}

/**
 * 创建 `delegate_task` 的工具定义。
 *
 * @param options - 依赖注入（全部来自 live agent 的 scope）：
 *   - `ctx`：该 agent 的 runtime context（提供 tools）
 *   - `nativeDefinition`：本轮原生 subagent 定义（参数与 output 的来源）
 *   - `executor`：配置的执行路由 `{provider, model, reasoningEffort}`
 *   - `economyRoutes`：配置的经济路由列表（执行期模式判定用）
 *   - `logger`：日志器
 * @returns 可直接 `ctx.tools.register(...)` 的工具定义。
 */
export function createDelegateTool({
  ctx, nativeDefinition, executor, experts = [], modelGroups, economyRoutes = [], watchdog, logger,
  expertRoles = DEFAULT_EXPERT_ROLES, effortPolicy = readEffortPolicy({}), availability, catalog,
  revision, currentRevision, fallbacks = [],
  modelPool, teamCards, authorizationView, profileMap, quotaBoardSnapshot, readQuotaSnapshot,
  approvalLedger, strikeTracker, nowMs,
}) {
  const routingPolicy = {
    executor,
    experts: Array.isArray(experts) ? experts : [],
    modelGroups,
    economyRoutes: Array.isArray(economyRoutes) ? economyRoutes : [],
    fallbacks: Array.isArray(fallbacks) ? fallbacks : [],
  };
  const parameters = cloneNativeParameters(nativeDefinition);
  // 子代显示名固定由「模型 + 渠道」拼成（见 freeChildName），调用方不再需要命名，
  // 所以把原生 `name` 参数从对外 schema 里拿掉——留着只会让人以为可以自定义。
  if (parameters?.properties !== undefined && parameters.properties !== null) {
    delete parameters.properties.name;
    parameters.properties.role = {
      type: 'string',
      description:
        'Optional configured expert role id (see the expert roles section). Omit or pass an empty string for no role. ' +
        'Unknown or malformed role ids are rejected with the available role ids; they never fall back to a plain delegation.',
    };
    parameters.properties.allow_protected = {
      type: 'boolean',
      description:
        'Explicitly allow a protected role, effort tier or model for this first dispatch (default false). ' +
        'Only a strict boolean true releases protection; naming a protected effort is not authorization.',
    };
    if (Array.isArray(parameters.required)) {
      parameters.required = parameters.required.filter((key) => key !== 'name' && key !== 'role' && key !== 'allow_protected');
    }
  }
  // output 同样复用原生 schema/render，保持 runId/agentId 与 foreground/continuable 格式一致。
  const output = nativeDefinition.output;
  if (output === undefined || output === null) {
    throw new Error('delegate_task: the native `subagent` definition exposes no output contract to reuse');
  }
  // 本次进程里已经交出去的名字。投影可能落后一两拍，自己再记一份，避免同批并发拿到同一个号。
  const handedNames = new Set();

  return {
    name: DELEGATE_TOOL_NAME,
    description:
      'Start an independent subagent and get its name. The runtime delivers a completion notice. ' +
      'Omit provider and model for ordinary delegation, or supply both to select a model. ' +
      'Name `reasoning_effort` only with an id that `list_subagent_models` lists for that model; omit it to use the model default. ' +
      'Use the optional `role` parameter to delegate as a configured expert role, and pass `allow_protected: true` to explicitly ' +
      'release a protected role, effort tier or model for this dispatch. Provider and model must still come from the configured ' +
      'delegation model list.',
    parameters,
    output,
    ...(nativeDefinition.host === undefined ? {} : { host: nativeDefinition.host }),
    async execute(args, exec) {
      // 统一模型池三态：null（损坏）fail-closed；undefined/'legacy' 走既有路径；有效对象走 5 档流水线。
      const poolKind = classifyModelPool(modelPool);
      if (poolKind === 'invalid') {
        throw structuredError(
          'Delegation refused: the unified model pool configuration is invalid (model_pool_invalid); '
          + 'delegation is disabled until the plugin settings are fixed.',
          { code: 'model_pool_invalid', reason: 'model_pool_invalid', activationCount: 0 },
        );
      }
      const caller = resolveCallerRole(exec);
      if (!caller.ok) throw new Error('This delegation needs an active main conversation.');
      if (caller.role !== 'root') throw new Error('Only the main conversation can delegate work.');

      const incoming = args !== null && typeof args === 'object' ? args : {};
      // 步骤 2：角色解析。未知/模糊/格式错误一律结构化拒绝，零激活，不降级为无角色。
      const roleSpec = resolveRoleSpec(incoming.role, { expertRoles });
      if (!roleSpec.ok) {
        const choices = Array.isArray(roleSpec.choices) ? roleSpec.choices : [];
        const code = roleSpec.code === 'CLARIFICATION_REQUIRED' ? 'CLARIFICATION_REQUIRED' : roleSpec.code;
        throw structuredError(
          `delegate_task could not resolve role ${JSON.stringify(incoming.role)} (${roleSpec.reason ?? roleSpec.code}). `
          + `Available roles: ${choices.length > 0 ? choices.join(', ') : '(none)'}. `
          + 'Pass a configured role id or omit `role`.',
          { code, fields: ['role'], choices, reason: roleSpec.reason ?? roleSpec.code, activationCount: 0 },
        );
      }
      const role = roleSpec.hit ? roleSpec.role : undefined;
      const allow = validateAllowProtected(incoming.allow_protected);
      if (!allow.ok) {
        throw structuredError('delegate_task: `allow_protected` must be a boolean when provided.', {
          code: allow.code, reason: allow.reason, fields: ['allow_protected'], activationCount: 0,
        });
      }

      const accepted = caller.header?.config ?? caller.agent.options ?? {};
      const route = {
        provider: typeof accepted.provider === 'string' ? accepted.provider : '',
        model: typeof accepted.model === 'string' ? accepted.model : '',
      };
      const mode = modeForRoute(route, routingPolicy);
      if (poolKind === 'unified') {
        return executeUnifiedDelegation({
          ctx, exec, incoming, role, allow, routingPolicy, currentRoute: route, mode,
          executor, experts, modelGroups, expertRoles, effortPolicy, availability,
          revision, currentRevision, watchdog, logger, handedNames, catalog,
          modelPool, teamCards, authorizationView, profileMap, quotaBoardSnapshot,
          readQuotaSnapshot, approvalLedger, strikeTracker, nowMs,
        });
      }
      // 步骤 3：路由与档位解析（含角色绑定/分组首选、首派可用性避让、5 档优先级、目录校验与参数剥离）。
      const resolved = resolveDelegationArgs(args, mode, executor, modelGroups, {
        expertRoles,
        effortPolicy,
        availability,
        nowMs: Date.now(),
        catalog,
        legacyExperts: experts,
        fallbacks,
        revision,
      });
      if (!resolved.ok) {
        if (resolved.code === 'CLARIFICATION_REQUIRED' || resolved.code === 'role_invalid' || resolved.code === 'roles_invalid') {
          throw structuredError(
            `delegate_task could not resolve role ${JSON.stringify(incoming.role)} (${resolved.reason ?? resolved.code}).`,
            {
              code: resolved.code, fields: ['role'], choices: resolved.choices ?? [],
              reason: resolved.reason ?? resolved.code, activationCount: 0,
            },
          );
        }
        if (resolved.code === 'route_not_configured') {
          throw structuredError(
            'This model is not in your delegation model list. Add it under Plugins → Subagent model settings, '
            + 'or pick one of the configured models. Delegation only uses models the user selected there.'
            + (role ? ` (role: ${role.id})` : ''),
            { code: 'route_not_configured', reason: resolved.reason, activationCount: 0 },
          );
        }
        if (resolved.code === 'model_unavailable' || resolved.code === 'effort_unsupported') {
          throw structuredError(`Delegation was refused: ${resolved.reason}`, {
            code: resolved.code, reason: resolved.reason, activationCount: 0,
          });
        }
        if (resolved.code === 'role_route_missing') {
          throw structuredError(`delegate_task: ${resolved.reason}. Configure a model for that role group first.`, {
            code: resolved.code, reason: resolved.reason, activationCount: 0,
          });
        }
        throw new Error(classifyExplicitRoute(args).kind === 'invalid'
          ? 'To select a model, provide both its provider and model.'
          : 'Choose an execution model in the plugin settings or run the setup tool.');
      }

      // 转发参数永不含控制参数。
      const forwardArgs = { ...resolved.args };
      delete forwardArgs.role;
      delete forwardArgs.allow_protected;
      const pair = typeof forwardArgs.provider === 'string' && forwardArgs.provider !== ''
          && typeof forwardArgs.model === 'string' && forwardArgs.model !== ''
        ? { provider: forwardArgs.provider, model: forwardArgs.model }
        : undefined;

      // 步骤 4：单源授权门禁（与 nativeGuard 同一判据：配置的派活列表，含 fallbacks 备选）。
      if (pair && !routeInConfiguration(pair, routingPolicy)) {
        throw structuredError(
          'This model is not in your delegation model list. Add it under Plugins → Subagent model settings, '
          + 'or pick one of the configured models. Delegation only uses models the user selected there.'
          + (role ? ` (role: ${role.id})` : ''),
          { code: 'route_not_configured', activationCount: 0 },
        );
      }

      // 可选宿主目录核对（步骤 3 后、看护登记前；异步且失败不猜）：显式 catalog 已在解析阶段校验；
      // 否则在 ctx 暴露 llm.listModels 时再核一次目标模型与档位。
      if (pair) {
        let catalogService = catalog;
        if (catalogService === undefined || catalogService === null) {
          try { catalogService = typeof ctx?.get === 'function' ? ctx.get('llm') : undefined; }
          catch { catalogService = undefined; }
        }
        await verifyCatalogModels(catalogService, pair, forwardArgs.reasoning_effort, exec.signal);
      }

      // 步骤 5：三轴保护门控（首派只有严格 allow_protected === true 才放行）。
      const requestedEffort = resolved.requestedEffort;
      const appliedEffort = resolved.appliedEffort;
      // legacy 执行器档位（无分组时 legacy-executor）同样参与模型轴保护。
      const legacyEffort = resolved.effortSource === 'legacy-executor'
        && typeof appliedEffort === 'string' && appliedEffort !== '' ? appliedEffort : undefined;
      const protection = checkProtection({
        role,
        requestedEffort,
        modelEffort: pair ? (rowEffortForRoute(modelGroups, pair) ?? legacyEffort) : undefined,
        modelEfforts: pair ? routeRowEfforts(modelGroups, pair) : (legacyEffort === undefined ? [] : [legacyEffort]),
        effortPolicy,
        allowProtected: allow.allowProtected === true,
      });
      if (!protection.ok) {
        const reasons = Array.isArray(protection.reasons) ? protection.reasons : [];
        throw structuredError(
          `Delegation was refused: protected (${reasons.join(', ') || 'policy_invalid'})`
          + `${pair ? ` for ${pair.provider}:${pair.model}` : ''}. `
          + 'Pass `allow_protected: true` explicitly to release this protected first dispatch, '
          + 'or lower the requested effort / choose an unprotected role or model.',
          {
            code: 'protected', effectiveProtected: true, reasons, requestedEffort, appliedEffort,
            routeSource: resolved.routeSource ?? 'legacy', activationCount: 0,
          },
        );
      }
      const effectiveProtected = protection.effectiveProtected === true;
      const protectedBypassed = protection.released === true;

      // 步骤 6：提示词组合、tier 与看护登记。
      if (role) forwardArgs.prompt = composeRolePrompt(forwardArgs.prompt, role, { effort: appliedEffort });
      const childRoute = pair ?? route;
      const childKey = routeKey(childRoute);
      const inExperts = (Array.isArray(experts) ? experts : []).some(expert => routeKey(expert) === childKey);
      const inExecutors = modelGroups ? modelGroups.executors.some(model => routeKey(model) === childKey)
        : childKey === routeKey(executor);
      let tier;
      if (role?.id === 'rescue') tier = 'rescue';
      else if (inExperts) tier = 'expert';
      else if (inExecutors) tier = 'executor';
      else if (role) tier = role.defaultGroup === 'experts' ? 'expert' : 'executor';
      else tier = undefined;

      const routeSource = resolved.routeSource ?? 'legacy';
      const requestedModel = typeof childRoute?.provider === 'string' && childRoute.provider !== ''
          && typeof childRoute?.model === 'string' && childRoute.model !== ''
        ? `${childRoute.provider}:${childRoute.model}`
        : 'unknown';
      const meta = {
        role,
        roleId: role?.id,
        protected: effectiveProtected,
        effectiveProtected,
        reasons: protection.reasons ?? [],
        routeSource,
        requestedEffort,
        appliedEffort,
        protectedBypassed,
        revision: resolved.revision ?? revision,
        heterogeneousReview: resolved.heterogeneousReview,
        heterogeneousReason: resolved.heterogeneousReason,
        executeAnchor: resolved.executeAnchor,
      };

      // 步骤 7：revision 复算；漂移则零激活停止，不登记看护、不调用宿主。
      const revisionAtStart = typeof revision === 'string' && revision !== '' ? revision : resolved.revision;
      const assertRevisionIntact = () => {
        if (typeof currentRevision !== 'function' || typeof revisionAtStart !== 'string' || revisionAtStart === '') return;
        let current;
        try { current = currentRevision(); } catch { current = undefined; }
        if (current !== revisionAtStart) {
          throw structuredError(
            'Delegation stopped: the routing snapshot changed after it was loaded (snapshot_drifted). '
            + 'Retry the delegation with the current settings.',
            { code: 'snapshot_drifted', reason: 'revision_changed', activationCount: 0 },
          );
        }
      };
      assertRevisionIntact();
      if (resolved.availabilityAllUnavailable === true) {
        logger?.warn?.('dsh-swarm-system: delegate_task all candidates marked unavailable, falling back to config order');
      }

      // 子代名字 = 模型 + 渠道：列表里那行灰字只显示名字，标题显示的是任务描述。
      const childProvider = typeof childRoute?.provider === 'string' ? childRoute.provider : '';
      const childModel = typeof childRoute?.model === 'string' ? childRoute.model : '';
      let ticket;
      let receipt;
      const beginWatchdog = (name) => {
        try { ticket = watchdog?.begin({ ...forwardArgs, name }, childRoute, tier, exec, meta); }
        catch { ticket = undefined; logger?.warn?.('dsh-swarm-system: monitoring could not start'); }
      };
      try {
        // 宿主按名字判重（同一父会话下不得重名），而名字只由路由决定：不先读已占用的号，
        // 同一个「渠道 + 模型」第 4 个子代起就会被永久拒绝（见 freeChildName）。
        // 所以派活前读一次父会话目录、直接取空号；投影落后或并发抢先时，再按宿主原文跳号重试。
        const taken = takenChildNames(ctx, exec.agent);
        for (const name of handedNames) taken.add(name);
        let childName = freeChildName({ provider: childProvider, model: childModel, taken });
        // 看护登记名必须与真正发送给宿主的名字一致。
        beginWatchdog(childName);
        for (let attempt = 0; ; attempt += 1) {
          // 同批并发的另一次派活可能刚交出去一个名字：每轮都把内存记录并进来再挑号。
          for (const name of handedNames) taken.add(name);
          // 每次调用宿主前都复算 revision：跨 await 的配置漂移必须在产生任何激活前停下。
          assertRevisionIntact();
          const nested = buildNestedCall(exec, {
            ...(ticket?.args ?? forwardArgs),
            name: childName,
          });
          let batch;
          try { batch = await ctx.tools.execute(nested); }
          catch {
            throw new Error('Delegation could not start. Check the subagent panel before trying again.');
          }
          const inner = resultOfNestedCall(batch, nested.calls[0].id);
          if (inner === undefined) {
            throw new Error('Delegation returned no confirmation. Check the subagent panel before trying again.');
          }
          if (inner.isError === true) {
            const detail = describeInnerFailure(inner);
            // 这个名字被别人抢先占了：先清理旧 ticket，再记占用、取下一空号、复算 revision、重新登记。
            if (attempt < 2 && /is already used/iu.test(detail)) {
              if (ticket !== undefined) {
                try { watchdog?.finish(ticket, undefined); }
                catch { logger?.warn?.('dsh-swarm-system: monitoring could not confirm the start'); }
                ticket = undefined;
              }
              taken.add(childName);
              for (const name of handedNames) taken.add(name);
              childName = freeChildName({ provider: childProvider, model: childModel, taken });
              assertRevisionIntact();
              beginWatchdog(childName);
              continue;
            }
            if (isRouteRefusal(detail)) {
              throw new Error('This model is not allowed for the current conversation. Check the subagent settings and start a new conversation.');
            }
            // 宿主自己的拒绝原因必须带出去：换成一句“检查模型可用性和权限”，模型只会换个写法反复重试。
            throw new Error(/does not support reasoning effort/i.test(detail)
              ? `Delegation was refused: ${detail}\nhint: omit \`reasoning_effort\` to use the model default, or pass an id that \`list_subagent_models\` lists for that model.`
              : `Delegation was refused: ${detail}`);
          }
          handedNames.add(childName);
          receipt = inner.value;
          const observedModel = extractObservedModel(receipt);
          const modelApplied = observedModel === 'unknown' ? 'unknown' : observedModel;
          logger?.info?.('dsh-swarm-system: delegate_task attribution ' + JSON.stringify({
            routeSource,
            roleId: role?.id,
            childId: receipt?.agentId ?? receipt?.name,
            requestedModel,
            observedModel,
            modelApplied,
            requestedEffort,
            appliedEffort,
            protectedBypassed,
          }));
          for (const context of inner.additionalContexts ?? []) exec.deferContext(context);
          if (inner.concludesTurn === true) exec.concludeTurn();
          return receipt;
        }
      } finally {
        // 只清理当前最新的 ticket（撞名重试时旧 ticket 已在中途 finish 过一次）。
        if (ticket !== undefined) {
          try { watchdog?.finish(ticket, receipt); }
          catch { logger?.warn?.('dsh-swarm-system: monitoring could not confirm the start'); }
        }
      }
    },
  };
}
