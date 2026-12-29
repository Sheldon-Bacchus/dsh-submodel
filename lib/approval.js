/**
 * dsh-swarm-system / approval.js —— 一次性 `approvalRef` 账本 + `ctx.userQuestions.ask` 弹窗选择 + 工作台卡片样式。
 *
 * 直接复用 SWS 仓 `packages/swarm/lib/confirmation/approval-ref.mjs`、
 * `approval-store.mjs` 与 `host-adapter.mjs` 的契约：
 * - 救火档 / 受保护思考强度必须由用户亲手在弹窗点击确认签发一次性 `approvalRef`（绑定 planHash + revision + expiresAt）；
 * - 额度见底 / 2-Strike 卡死一律调用宿主 `ctx.userQuestions.ask` 弹 4 选 1 确认卡，绝不靠模型自嗨或甩错误码了事；
 * - 复刻 `workbench.js` 卡片视觉 token（CSS 常量），避免重复造轮子。
 *
 * @module dsh-swarm-system/approval
 */
import { createHash, randomUUID } from 'node:crypto';
import { TWO_STRIKE_OPTIONS } from './strike-tracker.js';

export const APPROVAL_SOURCE = 'dispatch_approval';
const REQUIRED_KEYS = ['id', 'taskIds', 'taskRevisions', 'planHash', 'approvedAt', 'source'];
const ALLOWED_KEYS = new Set([...REQUIRED_KEYS, 'expiresAt']);
const HASH_RE = /^[0-9a-f]{64}$/;
const cmpAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const nonEmpty = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);
const normOpt = (v) => nonEmpty(v) ?? null;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const parseIsoMs = (v) => (typeof v === 'string' && v.trim() !== '' ? Date.parse(v) : Number.NaN);

export const QUOTA_EXHAUSTED_OPTIONS = Object.freeze([
  Object.freeze({ id: 'next_tier', label: '换下一档', description: '改用下一个可用档位继续执行当前任务' }),
  Object.freeze({ id: 'other_subscription', label: '换另一家有额度的订阅', description: '保持同档，切到仍有额度的另一渠道' }),
  Object.freeze({ id: 'self_handle', label: '主脑自己干', description: '不启动子代理，由当前主会话直接处理' }),
  Object.freeze({ id: 'cancel', label: '取消', description: '中止此次派发，启动 0 个子代理' }),
]);

/** 直接搬运自 sws/packages/swarm/client/workbench.js 的轻量卡片样式 tokens。 */
export const WORKBENCH_CARD_CSS = [
  '.sws-ap-task{padding:5px 7px;border-radius:6px;border:1px solid var(--dsw-alias-border-l3,rgba(148,163,184,0.22));background:rgba(15,23,42,0.16);font-size:11px;line-height:1.4;color:var(--dsw-alias-label-secondary,#cbd5e1);display:flex;flex-direction:column;gap:2px}',
  '.sws-ap-task-title,.sws-ap-task-desc,.sws-ap-task-detail,.sws-ap-task-scopes{font-size:11px;min-width:0}',
  '.sws-ap-task-desc,.sws-ap-task-detail,.sws-ap-task-scopes{color:var(--dsw-alias-label-tertiary,#94a3b8)}',
  '.sws-ap-actions{display:flex;align-items:center;gap:6px;flex:none}',
  '.sws-wb-btn{padding:3px 9px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,rgba(148,163,184,0.35));background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer}',
  '.sws-wb-btn-primary{background:#2563eb;border-color:#3b82f6;color:#fff}',
  '.sws-wb-btn[disabled]{opacity:0.55;cursor:not-allowed}',
  '.sws-lp-badge{padding:1px 6px;border-radius:4px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.35));background:rgba(148,163,184,0.1)}',
].join('\n');

function resolveCanonicalTaskId(task) {
  const hasTaskId = task?.taskId !== undefined && task?.taskId !== null && String(task.taskId).trim() !== '';
  const hasId = task?.id !== undefined && task?.id !== null && String(task.id).trim() !== '';
  const taskIdStr = hasTaskId ? String(task.taskId).trim() : undefined;
  const idStr = hasId ? String(task.id).trim() : undefined;
  if (taskIdStr !== undefined && idStr !== undefined && taskIdStr !== idStr) {
    return { ok: false, error: `conflicting task.id ("${idStr}") and task.taskId ("${taskIdStr}")` };
  }
  const canonical = taskIdStr ?? idStr;
  if (!canonical) return { ok: false, error: 'task must provide a non-empty taskId or id' };
  return { ok: true, id: canonical };
}

function normalizePlanTask(task) {
  const resolved = resolveCanonicalTaskId(task);
  if (!resolved.ok) throw new TypeError(resolved.error);
  if (!Number.isInteger(task?.revision) || task.revision < 0) {
    throw new TypeError(`task "${resolved.id}" must provide a non-negative integer revision`);
  }
  return { ...task, taskId: resolved.id };
}

export function canonicalizePlanItems(items) {
  if (!Array.isArray(items)) throw new TypeError('plan items must be an array');
  return items.map((item) => {
    const resolved = resolveCanonicalTaskId(item);
    if (!resolved.ok) throw new TypeError(resolved.error);
    const raw = Array.isArray(item?.writeScopes) ? item.writeScopes : [];
    const writeScopes = [...new Set(raw.filter((s) => typeof s === 'string'))].sort(cmpAscii);
    return {
      model: item.model,
      name: normOpt(item.name),
      provider: item.provider,
      reasoningEffort: normOpt(item.reasoningEffort),
      revision: item.revision,
      role: normOpt(item.role),
      taskId: resolved.id,
      writeScopes,
    };
  }).sort((a, b) => cmpAscii(String(a.taskId), String(b.taskId)));
}

export function computePlanHash(items) {
  return createHash('sha256').update(JSON.stringify(canonicalizePlanItems(items)), 'utf8').digest('hex');
}

/** 进程级一次性 approvalRef 账本（登记已签发 id，已消费 id 不可重放）。 */
export function createApprovalLedger() {
  const issued = new Map();
  const consumed = new Map();
  return {
    issue(ref) {
      if (!isPlainObject(ref)) return false;
      const id = nonEmpty(ref.id);
      if (!id || issued.has(id) || consumed.has(id)) return false;
      issued.set(id, {
        planHash: ref.planHash,
        approvedAt: ref.approvedAt,
        expiresAt: ref.expiresAt,
        taskIds: Array.isArray(ref.taskIds) ? [...ref.taskIds] : [],
        taskRevisions: isPlainObject(ref.taskRevisions) ? { ...ref.taskRevisions } : {},
      });
      return true;
    },
    isIssued: (id) => typeof id === 'string' && issued.has(id),
    getIssued(id) {
      if (typeof id !== 'string' || !issued.has(id)) return undefined;
      const rec = issued.get(id);
      return Object.freeze({
        planHash: rec.planHash,
        approvedAt: rec.approvedAt,
        expiresAt: rec.expiresAt,
        taskIds: Object.freeze([...rec.taskIds]),
        taskRevisions: Object.freeze({ ...rec.taskRevisions }),
      });
    },
    has: (id) => typeof id === 'string' && consumed.has(id),
    consume(id, meta = {}) {
      if (typeof id !== 'string' || !id.trim() || consumed.has(id)) return false;
      consumed.set(id, { ...meta, consumedAt: Date.now() });
      return true;
    },
    get issuedSize() { return issued.size; },
    get size() { return consumed.size; },
  };
}

/** 签发一次性 approvalRef（仅应由用户点击弹窗确认后调用）。 */
export function mintApprovalRef({
  id = randomUUID(),
  selectedTasks,
  planHash,
  nowMs = Date.now(),
  ttlMs = 180_000,
  ledger,
} = {}) {
  if (!Array.isArray(selectedTasks) || selectedTasks.length === 0) {
    throw new TypeError('selectedTasks must be a non-empty array');
  }
  if (typeof planHash !== 'string' || !HASH_RE.test(planHash)) {
    throw new TypeError('planHash must be a 64-char sha256 hex string');
  }
  const normalizedTasks = selectedTasks.map(normalizePlanTask);
  const computedHash = computePlanHash(normalizedTasks);
  if (computedHash !== planHash) {
    throw new TypeError('planHash does not match canonical hash of selectedTasks');
  }
  const taskIds = normalizedTasks.map((t) => t.taskId);
  const taskRevisions = Object.fromEntries(normalizedTasks.map((t) => [t.taskId, t.revision]));
  const ref = Object.freeze({
    id: String(id),
    taskIds: Object.freeze(taskIds),
    taskRevisions: Object.freeze(taskRevisions),
    planHash,
    approvedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + ttlMs).toISOString(),
    source: APPROVAL_SOURCE,
  });
  if (ledger && typeof ledger.issue === 'function') {
    if (!ledger.issue(ref)) throw new Error(`approvalRef.id "${ref.id}" could not be registered as issued`);
  }
  return ref;
}

/** 校验并一次性消费 approvalRef（强校验已签发记录、不可关闭签发核验、expiresAt 必填与目标 planHash 实时复算）。 */
export function verifyAndConsumeApprovalRef({ approvalRef, selectedTasks, planHash, ledger, nowMs = Date.now() }) {
  const mismatch = (error) => ({ ok: false, status: 409, code: 'APPROVAL_MISMATCH', error });
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    return mismatch('nowMs must be a finite timestamp');
  }
  if (!isPlainObject(approvalRef)) return mismatch('approvalRef must be a plain object');
  const keys = Object.keys(approvalRef);
  if (keys.some((k) => !ALLOWED_KEYS.has(k)) || REQUIRED_KEYS.some((k) => !Object.hasOwn(approvalRef, k))) {
    return mismatch('approvalRef structure is invalid');
  }
  const id = nonEmpty(approvalRef.id);
  if (!id || approvalRef.id !== id) return mismatch('approvalRef.id must be a non-empty string');
  if (approvalRef.source !== APPROVAL_SOURCE) return mismatch(`approvalRef.source must be "${APPROVAL_SOURCE}"`);
  const approvedAtMs = parseIsoMs(approvalRef.approvedAt);
  if (!Number.isFinite(approvedAtMs) || approvedAtMs > nowMs + 60_000) {
    return mismatch('approvalRef.approvedAt must be a valid non-future ISO-8601 timestamp');
  }
  // expiresAt 必填：禁止删除 expiresAt 绕过过期校验。
  const expMs = parseIsoMs(approvalRef.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= nowMs || expMs <= approvedAtMs) {
    return mismatch('approvalRef.expiresAt is missing, expired, or invalid');
  }
  if (!Array.isArray(selectedTasks) || selectedTasks.length === 0) {
    return mismatch('selectedTasks must be a non-empty array');
  }
  if (!Array.isArray(approvalRef.taskIds) || approvalRef.taskIds.length !== selectedTasks.length) {
    return mismatch('approvalRef.taskIds does not match selected tasks');
  }
  let normalizedTasks;
  try {
    normalizedTasks = selectedTasks.map(normalizePlanTask);
  } catch (err) {
    return mismatch(err instanceof Error ? err.message : String(err));
  }
  const refIds = new Set();
  for (const tid of approvalRef.taskIds) {
    const s = nonEmpty(tid);
    if (!s || s !== tid || refIds.has(s)) return mismatch('approvalRef.taskIds contains invalid or duplicate taskId');
    refIds.add(s);
  }
  if (!normalizedTasks.every((t) => refIds.has(t.taskId))) {
    return mismatch('approvalRef.taskIds does not match selected tasks');
  }
  if (!isPlainObject(approvalRef.taskRevisions) || Object.keys(approvalRef.taskRevisions).length !== selectedTasks.length) {
    return mismatch('approvalRef.taskRevisions does not match selected tasks');
  }
  for (const t of normalizedTasks) {
    if (!Object.hasOwn(approvalRef.taskRevisions, t.taskId) || approvalRef.taskRevisions[t.taskId] !== t.revision) {
      return mismatch(`approvalRef.taskRevisions mismatch for task "${t.taskId}"`);
    }
  }
  if (typeof approvalRef.planHash !== 'string' || !HASH_RE.test(approvalRef.planHash) || approvalRef.planHash !== planHash) {
    return mismatch('approvalRef.planHash does not match current dispatch plan');
  }
  // 按当前目标字段实时复算 planHash，禁止改目标后复用旧 hash。
  const recomputedHash = computePlanHash(normalizedTasks);
  if (recomputedHash !== approvalRef.planHash) {
    return mismatch('selectedTasks do not match approvalRef.planHash');
  }
  if (!ledger || typeof ledger.consume !== 'function') {
    return { ok: false, status: 500, code: 'APPROVAL_LEDGER_MISSING', error: 'approval ledger is required for verification' };
  }
  // 禁止伪造从未签发的新 id，并核对签发快照（不可通过参数跳过）。
  if (typeof ledger.isIssued !== 'function' || typeof ledger.getIssued !== 'function') {
    return { ok: false, status: 500, code: 'APPROVAL_LEDGER_INVALID', error: 'approval ledger must support issued record verification' };
  }
  const issuedRecord = ledger.getIssued(id);
  if (!issuedRecord) {
    return { ok: false, status: 403, code: 'APPROVAL_UNKNOWN', error: `approvalRef.id "${id}" was never issued by this ledger` };
  }
  const issuedIds = Array.isArray(issuedRecord.taskIds) ? [...issuedRecord.taskIds].sort(cmpAscii) : [];
  const refSortedIds = [...approvalRef.taskIds].sort(cmpAscii);
  const idsEqual = issuedIds.length === refSortedIds.length && issuedIds.every((v, i) => v === refSortedIds[i]);
  const revsEqual = isPlainObject(issuedRecord.taskRevisions)
    && Object.keys(issuedRecord.taskRevisions).length === Object.keys(approvalRef.taskRevisions).length
    && normalizedTasks.every((t) => issuedRecord.taskRevisions[t.taskId] === approvalRef.taskRevisions[t.taskId]);
  if (
    issuedRecord.planHash !== approvalRef.planHash
    || issuedRecord.expiresAt !== approvalRef.expiresAt
    || issuedRecord.approvedAt !== approvalRef.approvedAt
    || !idsEqual
    || !revsEqual
  ) {
    return mismatch('approvalRef does not match issued approval record');
  }
  if (ledger.has?.(id) || !ledger.consume(id, { planHash, approvedAt: approvalRef.approvedAt })) {
    return { ok: false, status: 409, code: 'APPROVAL_REPLAY', error: `approvalRef.id "${id}" has already been consumed` };
  }
  return { ok: true, id, approvedAt: approvalRef.approvedAt, planHash };
}

function extractCustomText(answer) {
  if (typeof answer?.customText === 'string' && answer.customText.trim() !== '') return answer.customText;
  if (typeof answer?.custom === 'string' && answer.custom.trim() !== '') return answer.custom;
  if (answer?.custom !== undefined && answer?.custom !== null && typeof answer.custom !== 'string' && answer.custom !== false) {
    return String(answer.custom);
  }
  return undefined;
}

function resolveUserQuestionsService(ctx) {
  if (ctx?.userQuestions && typeof ctx.userQuestions.ask === 'function') return ctx.userQuestions;
  if (typeof ctx?.get === 'function') {
    try {
      const svc = ctx.get('userQuestions');
      if (svc && typeof svc.ask === 'function') return svc;
    } catch { /* ignore */ }
  }
  return undefined;
}

function raceWithSignalAndTimeout(promise, signal, timeoutMs) {
  if (!signal && !(Number.isFinite(timeoutMs) && timeoutMs > 0)) return promise;
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const cleanup = () => {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const err = new Error('aborted');
      err.code = 'ABORTED';
      reject(err);
    };
    if (signal?.aborted === true) return onAbort();
    if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true });
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        const err = new Error(`timed out after ${timeoutMs}ms`);
        err.code = 'CONFIRMATION_TIMEOUT';
        reject(err);
      }, timeoutMs);
    }
    promise.then(
      (val) => { if (!settled) { settled = true; cleanup(); resolve(val); } },
      (err) => { if (!settled) { settled = true; cleanup(); reject(err); } },
    );
  });
}

/**
 * 调用宿主 `ctx.userQuestions.ask` 弹出单选决策卡（零激活安全：拒绝自定义文本、严格校验 questionId）。
 */
export async function requestInteractiveChoice(ctx, params = {}) {
  const {
    agent = ctx?.agent,
    signal,
    questionId = randomUUID(),
    header = '需要你的确认',
    question,
    detail,
    options,
    intentKind = 'swarm-system-decision',
    timeoutMs,
  } = params;
  if (signal?.aborted === true) return { ok: false, code: 'ABORTED', activationCount: 0 };
  if (!nonEmpty(question)) return { ok: false, code: 'INVALID_QUESTION', activationCount: 0 };
  if (!Array.isArray(options) || options.length === 0) return { ok: false, code: 'INVALID_OPTIONS', activationCount: 0 };
  const userQuestions = resolveUserQuestionsService(ctx);
  if (!userQuestions) {
    return { ok: false, code: 'USER_QUESTIONS_UNAVAILABLE', error: 'Host ctx.userQuestions.ask service is unavailable', activationCount: 0 };
  }

  const askRequest = {
    agent,
    signal,
    questions: [{
      id: questionId,
      header,
      question,
      detail: nonEmpty(detail) ?? question,
      multi_select: false,
      allowCustom: false,
      intent: { kind: intentKind },
      options: options.map((opt) => ({ label: opt.label, description: opt.description ?? '' })),
    }],
  };

  let response;
  try {
    response = await raceWithSignalAndTimeout(Promise.resolve().then(() => userQuestions.ask(askRequest)), signal, timeoutMs);
  } catch (err) {
    if (err?.code === 'ASK_CANCELLED') return { ok: false, code: 'USER_CANCELLED', activationCount: 0 };
    if (signal?.aborted === true || err?.code === 'ABORTED') return { ok: false, code: 'ABORTED', activationCount: 0 };
    if (err?.code === 'CONFIRMATION_TIMEOUT') return { ok: false, code: 'CONFIRMATION_TIMEOUT', activationCount: 0 };
    return { ok: false, code: 'INVALID_CONFIRMATION_RESPONSE', error: err instanceof Error ? err.message : String(err), activationCount: 0 };
  }

  if (!isPlainObject(response)) return { ok: false, code: 'INVALID_CONFIRMATION_RESPONSE', activationCount: 0 };
  if (response.status === 'pending' || response.pending === true || response.timedOut === true) return { ok: false, code: 'CONFIRMATION_TIMEOUT', activationCount: 0 };
  if (response.cancelled === true) return { ok: false, code: 'USER_CANCELLED', activationCount: 0 };
  if (response.skipped === true) return { ok: false, code: 'USER_SKIPPED', activationCount: 0 };

  const answers = Array.isArray(response.answers) ? response.answers : null;
  const answer = answers?.[0];
  if (!answers || answers.length !== 1 || answer?.id !== questionId) return { ok: false, code: 'INVALID_CONFIRMATION_RESPONSE', activationCount: 0 };
  if (answer.skipped === true) return { ok: false, code: 'USER_SKIPPED', activationCount: 0 };
  if (extractCustomText(answer) !== undefined) return { ok: false, code: 'INVALID_CONFIRMATION_RESPONSE', error: 'Custom text is not accepted', activationCount: 0 };

  const selected = Array.isArray(answer.selected) ? answer.selected : null;
  if (!selected || selected.length === 0) return { ok: false, code: selected ? 'USER_SKIPPED' : 'INVALID_CONFIRMATION_RESPONSE', activationCount: 0 };
  const pickedRaw = selected[0];
  const picked = typeof pickedRaw === 'string' ? pickedRaw : nonEmpty(pickedRaw?.label);
  if (selected.length !== 1 || !picked) return { ok: false, code: 'INVALID_CONFIRMATION_RESPONSE', activationCount: 0 };

  const match = options.find((opt) => opt.label === picked);
  if (!match) return { ok: false, code: 'INVALID_CONFIRMATION_RESPONSE', activationCount: 0 };
  return { ok: true, questionId, action: match.id, label: match.label };
}

/** 场景 1：额度见底弹窗（整档空或显式点名耗尽）。 */
export async function requestQuotaExhaustedDecision(ctx, params = {}) {
  const { tierLabel = params.tier ?? '', routeLabel = '' } = params;
  const question = `当前 ${routeLabel || tierLabel || '所选模型'} 额度已见底（来源：${params.source ?? 'dsh-quota-board/429'}），请选择下一步：`;
  return requestInteractiveChoice(ctx, {
    ...params,
    header: '额度见底 · 请选择策略',
    question,
    options: QUOTA_EXHAUSTED_OPTIONS,
    intentKind: 'quota-exhausted',
  });
}

/** 场景 2：2-Strike 连续失败升级弹窗；仅选 `rescue_once` 时签发一次性 approvalRef。 */
export async function requestTwoStrikeDecision(ctx, params = {}) {
  const { strikeReport, selectedTasks, planHash, ledger, nowMs, ttlMs = 180_000 } = params;
  const summary = strikeReport?.summary || '已连续 2 次确认失败';
  const question = `任务已触发 2-Strike 硬门禁（${summary}），请选择下一步：`;
  const decision = await requestInteractiveChoice(ctx, {
    ...params,
    header: '2-Strike 升级确认',
    question,
    options: TWO_STRIKE_OPTIONS,
    intentKind: 'two-strike-escalation',
  });
  if (!decision.ok) return decision;
  if (decision.action === 'rescue_once') {
    if (!Array.isArray(selectedTasks) || selectedTasks.length === 0 || !HASH_RE.test(String(planHash ?? ''))) {
      return { ok: false, code: 'APPROVAL_PLAN_INVALID', error: 'valid selectedTasks and planHash are required for rescue_once', activationCount: 0 };
    }
    if (!ledger || typeof ledger.issue !== 'function') {
      return { ok: false, code: 'APPROVAL_LEDGER_REQUIRED', error: 'approval ledger with issue() is required to mint rescue_once approvalRef', activationCount: 0 };
    }
    // 在用户实际确认完成后采样签发时钟，避免长时间停留弹窗导致签出即过期。
    const mintedAt = nowMs !== undefined ? nowMs : Date.now();
    return {
      ...decision,
      approvalRef: mintApprovalRef({ selectedTasks, planHash, nowMs: mintedAt, ttlMs, ledger }),
    };
  }
  return decision;
}

/** 场景 3：救火档 / 受保护强思考首派确认弹窗，批准后签发一次性 approvalRef。 */
export async function requestProtectedDispatchApproval(ctx, params = {}) {
  const { reasons = [], routeLabel = '', selectedTasks, planHash, ledger, nowMs, ttlMs = 180_000 } = params;
  const approveOpt = { id: 'approve_once', label: '单次授权启动', description: '签发一次性 approvalRef，仅本次派发有效，不持久化放行' };
  const cancelOpt = { id: 'cancel', label: '取消', description: '中止派发，启动 0 个子代理' };
  const decision = await requestInteractiveChoice(ctx, {
    ...params,
    header: '受保护档位 · 单次授权',
    question: `即将调用受保护目标 ${routeLabel}（命中：${reasons.join(', ') || 'protected'}），是否单次授权？`,
    options: [approveOpt, cancelOpt],
    intentKind: 'plan-review',
  });
  if (!decision.ok) return decision;
  if (decision.action === 'approve_once') {
    if (!Array.isArray(selectedTasks) || selectedTasks.length === 0 || !HASH_RE.test(String(planHash ?? ''))) {
      return { ok: false, code: 'APPROVAL_PLAN_INVALID', activationCount: 0 };
    }
    if (!ledger || typeof ledger.issue !== 'function') {
      return { ok: false, code: 'APPROVAL_LEDGER_REQUIRED', error: 'approval ledger with issue() is required to mint protected dispatch approvalRef', activationCount: 0 };
    }
    // 在用户实际确认完成后采样签发时钟，避免长时间停留弹窗导致签出即过期。
    const mintedAt = nowMs !== undefined ? nowMs : Date.now();
    return {
      ...decision,
      approved: true,
      approvalRef: mintApprovalRef({ selectedTasks, planHash, nowMs: mintedAt, ttlMs, ledger }),
    };
  }
  return { ok: false, code: 'USER_CANCELLED', action: 'cancel', activationCount: 0 };
}
