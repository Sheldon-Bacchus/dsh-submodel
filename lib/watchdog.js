import { randomUUID } from 'node:crypto';
import { readLive, readModelGroups, readWatchdog, routingSnapshot, CONFIG_ENTRY } from './config.js';
import {
  HOST_SELECTION_ENTRY_ID, checkFourAxisProtection, checkProtection, filterCandidatesByAvailability,
  resolveRetryEffort, routeKey, routeRowEfforts,
} from './policy.js';
import { extractObservedModel } from './delegation.js';

const LIMITS = Object.freeze({ pending: 60_000, release: 30_000, attempt: 30 * 60_000 });
const RETRY_CODES = new Set(['RATE_LIMIT', 'TIMEOUT', 'TRANSPORT', 'SERVER']);
const MIN_HOST_RETRIES = 5;
const USAGE_KEYS = ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];
const NAME = /^[a-z][a-z0-9-]{0,31}$/u;
const REMINDER = '请尽快收尾，优先交回已有结论、证据和待核实项。';
const NOTICE_SOURCE = 'dsh-swarm-system-watchdog';
const samePair = (left, right) => typeof left?.provider === 'string' && left.provider !== '' &&
  typeof left.model === 'string' && left.model !== '' && routeKey(left) === routeKey(right);
const endKey = ({ id, runId }) => JSON.stringify([id, runId]);
const shortId = () => randomUUID().slice(0, 12).replaceAll('-', '');
const projectionSnapshot = (projections, session, keys) => typeof projections.getProjections === 'function'
  ? projections.getProjections(session, keys)
  : projections.snapshot(session, keys);

export function sumUsage(value) {
  if (!value) return undefined;
  let total = 0;
  for (const key of USAGE_KEYS) {
    const part = value[key];
    if (!Number.isSafeInteger(part) || part < 0) return undefined;
    total += part;
  }
  return Number.isSafeInteger(total) ? total : undefined;
}

function includesContent(blocks) {
  return Array.isArray(blocks) && blocks.some(block => block?.type !== 'text' || Boolean(block.text?.trim()));
}

function observeAssistant(attempt, event) {
  const { usage, stream, message, turn } = event.data;
  if (turn !== attempt.turn) {
    attempt.incomplete = true;
    return;
  }
  if (message?.source?.kind === 'model' && !samePair(attempt.route, message.source)) attempt.routeChanged = true;
  if (includesContent(message?.content)) attempt.hasOutput = true;
  let streamedUsage;
  let finish;
  for (const record of Array.isArray(stream) ? stream : []) {
    if (record.type === 'chunk' && record.chunk?.type === 'finish') finish = record.chunk.reason?.kind;
    if (record.type === 'chunk' && record.chunk?.type === 'usage') streamedUsage = record.chunk.usage;
    if ((record.type === 'text-chunks' && record.texts?.some(text => text.trim())) ||
        record.type === 'tool-call-chunks' ||
        (record.type === 'reasoning-chunks' && record.texts?.some(text => text.trim())) ||
        (record.type === 'chunk' && (
          (['text-delta', 'reasoning-delta'].includes(record.chunk?.type) && record.chunk.text?.trim()) ||
          record.chunk?.type === 'tool-call-delta' ||
          (record.chunk?.type === 'block-start' && record.chunk.blockType === 'tool-call') ||
          (record.chunk?.type === 'block-end' && record.chunk.block && includesContent([record.chunk.block]))
        ))) attempt.hasOutput = true;
  }
  // A final reply can be durable while its turn still reports running. Inserting
  // input there would extend the turn and start another model request.
  attempt.waitForProgress = event.type !== 'assistant/message' || event.data.interrupted === true ||
    finish === 'max-tokens' || !message?.content?.some(block => block.type === 'tool-call');
  const reported = usage ?? streamedUsage;
  const total = reported == null ? undefined : sumUsage({
    uncachedInputTokens: reported.inputTokens,
    outputTokens: reported.outputTokens,
    cacheReadTokens: reported.cacheReadTokens === undefined ? 0 : reported.cacheReadTokens,
    cacheWriteTokens: reported.cacheWriteTokens === undefined ? 0 : reported.cacheWriteTokens,
  });
  // DSH rc.5 can emit the same all-zero chunk for a missing provider sample.
  // A previous step's usage cannot make the current failed attempt eligible.
  attempt.reportedUsage = total > 0 ? total : undefined;
  attempt.lastRequest = { step: event.data.step, seq: event.seq, usage: attempt.reportedUsage };
}

function notice(agent, text, id = randomUUID()) {
  agent.inject({
    id, role: 'user', content: [{ type: 'text', text }],
    source: { kind: NOTICE_SOURCE, form: 'notice', summary: text.slice(0, 120) },
  });
}

function rowEffortOf(row) {
  return typeof row?.reasoningEffort === 'string' && row.reasoningEffort !== '' ? row.reasoningEffort : undefined;
}

/**
 * 保护过滤：绝不让改派落到受保护角色、受保护任务或命中 protectedEfforts 的目标档位。
 * `options.effortPolicy` 缺失/畸形一律 fail-closed（返回空候选）。
 */
function filterCandidatesByProtection(candidates, rowEffortOfCandidate, options, modelEffortsOfCandidate) {
  const policy = options?.effortPolicy;
  if (policy === undefined || policy === null) return [];
  if (options.protected === true || options.effectiveProtected === true) return [];
  const role = options.role;
  if (role?.protected === true) return [];
  if (role?.id === 'rescue' && policy.protectRescueRole !== false) return [];
  return candidates.filter((candidate) => {
    const rowEffort = rowEffortOfCandidate(candidate);
    const targetEffort = typeof role?.defaultEffort === 'string' && role.defaultEffort !== ''
      ? role.defaultEffort : rowEffort;
    const modelEfforts = typeof modelEffortsOfCandidate === 'function'
      ? modelEffortsOfCandidate(candidate) : undefined;
    return checkProtection({
      role,
      requestedEffort: targetEffort,
      modelEffort: rowEffort,
      ...(Array.isArray(modelEfforts) ? { modelEfforts } : {}),
      effortPolicy: policy,
      allowProtected: false,
    }).ok === true;
  });
}

function laterModels(groups, tier, route, availability, options, nowMs) {
  // 兼容旧第 5 参数字 nowMs：`laterModels(groups, tier, route, availability, nowMs)`。
  if (typeof options === 'number') {
    nowMs = options;
    options = undefined;
  }
  const none = { candidates: [], allUnavailable: false };
  if (tier === 'rescue' || (tier !== 'expert' && tier !== 'executor')) return none;
  const rows = tier === 'expert' ? groups?.experts : groups?.executors;
  if (!Array.isArray(rows)) return none;
  const position = rows.findIndex(row => samePair(route, row));
  const base = position < 0 ? [] : rows.slice(position + 1).map(({ provider, model }) => ({ provider, model }));
  if (base.length === 0) return { candidates: base, allUnavailable: false };
  let candidates = base;
  let allUnavailable = false;
  if (availability !== undefined && availability !== null) {
    try {
      const filtered = filterCandidatesByAvailability(base, availability, { nowMs });
      if (Array.isArray(filtered?.verified) && Array.isArray(filtered?.fallback)) {
        // 分层：verified 层严格先于 fallback 层，保留 fallback 供保护过滤与多轮重试回落。
        candidates = filtered.verified.length > 0
          ? [...filtered.verified, ...filtered.fallback]
          : filtered.fallback.length > 0 ? filtered.fallback : base;
        allUnavailable = filtered.allUnavailable === true;
      } else if (Array.isArray(filtered?.candidates)) {
        candidates = filtered.candidates;
      }
    } catch { candidates = base; }
  }
  if (options === undefined || options === null || typeof options !== 'object') {
    return { candidates, allUnavailable };
  }
  const rowFor = (candidate) => rows.find(row => samePair(row, candidate));
  return {
    candidates: filterCandidatesByProtection(
      candidates,
      (candidate) => rowEffortOf(rowFor(candidate)),
      options,
      (candidate) => routeRowEfforts(groups, candidate),
    ),
    allUnavailable,
  };
}

/** 改派目标在所属组里的配置档位；未配置返回 undefined（交给模型默认）。 */
function candidateRowEffort(groups, tier, route) {
  const rows = tier === 'expert' ? groups.experts : groups.executors;
  const row = rows.find(item => samePair(item, route));
  return typeof row?.reasoningEffort === 'string' && row.reasoningEffort !== '' ? row.reasoningEffort : undefined;
}

/** 统一模型池三态（与 delegation.js 同判据）：null/畸形 → invalid；undefined/'legacy' → legacy；有 rows 数组 → pool。 */
function watchdogPoolKind(modelPool) {
  if (modelPool === null) return 'invalid';
  if (modelPool === undefined || modelPool === 'legacy') return 'legacy';
  if (typeof modelPool === 'object' && Array.isArray(modelPool.rows)) return 'pool';
  return 'invalid';
}

/** 模型池行里表示默认档位的字段（defaultEffort，兼容 reasoningEffort 的旧写法）。 */
function poolRowEffort(row) {
  if (typeof row?.defaultEffort === 'string' && row.defaultEffort !== '') return row.defaultEffort;
  return rowEffortOf(row);
}

/**
 * 统一模型池下的自动改派候选计算（唯一入口，fail-closed）。
 * - 受保护源任务（受保护旗标、rescue 角色、未知档位、effortPolicy.protectedTiers 命中）一律 []；
 * - 只允许源任务同档中排在其后的行；跨档不出现；
 * - 每个候选行都过四轴保护（strict allowProtected:false），受保护行/角色/effort 被剔除；
 * - effortPolicy 缺失/畸形时不产出任何候选。
 */
export function poolAutoRetryCandidates({
  modelPool, effortPolicy, role, tier, initial, availability,
  protected: flaggedProtected = false, effectiveProtected = false, nowMs,
} = {}) {
  const KNOWN_TIERS = ['fast', 'work', 'check', 'think', 'rescue'];
  const source = typeof tier === 'string' && tier !== '' ? tier : undefined;
  const roleId = role?.id ?? role;
  const policyTiers = effortPolicy !== undefined && effortPolicy !== null && Array.isArray(effortPolicy.protectedTiers)
    ? effortPolicy.protectedTiers
    : ['rescue'];
  const sourceProtected = flaggedProtected === true || effectiveProtected === true
    || role?.protected === true || roleId === 'rescue' || roleId === 'protected'
    || source === undefined || !KNOWN_TIERS.includes(source)
    || policyTiers.includes(source);
  if (sourceProtected) return { sourceProtected: true, candidates: [], allUnavailable: false, tier: source };
  const empty = { sourceProtected: false, candidates: [], allUnavailable: false, tier: source };
  if (modelPool === null || typeof modelPool !== 'object' || !Array.isArray(modelPool.rows)) return empty;
  if (effortPolicy === undefined || effortPolicy === null) return empty;
  const rows = modelPool.rows.filter(row => row !== null && typeof row === 'object');
  const tierRows = rows.filter(row => row.tier === source
    && typeof row.provider === 'string' && row.provider !== ''
    && typeof row.model === 'string' && row.model !== '');
  const at = tierRows.findIndex(row => samePair(row, initial));
  if (at < 0) return empty;
  const base = tierRows.slice(at + 1).map(row => ({ provider: row.provider, model: row.model }));
  if (base.length === 0) return empty;
  let filtered = base;
  let allUnavailable = false;
  if (availability !== undefined && availability !== null) {
    try {
      const hint = filterCandidatesByAvailability(base, availability, { nowMs });
      if (Array.isArray(hint?.verified) && Array.isArray(hint?.fallback)) {
        filtered = hint.verified.length > 0
          ? [...hint.verified, ...hint.fallback]
          : (hint.fallback.length > 0 ? hint.fallback : base);
        allUnavailable = hint.allUnavailable === true;
      } else if (Array.isArray(hint?.candidates)) {
        filtered = hint.candidates;
      }
    } catch {
      filtered = base;
    }
  }
  const kept = [];
  for (const candidate of filtered) {
    const row = tierRows.find(item => samePair(item, candidate));
    if (!row) continue;
    const matchingRows = rows.filter(item => samePair(item, candidate));
    const modelEffort = poolRowEffort(row);
    const effortSet = [...new Set(
      matchingRows.map(item => poolRowEffort(item)).filter(value => typeof value === 'string' && value !== ''),
    )];
    const retryEffort = resolveRetryEffort({ role, candidateRowEffort: modelEffort });
    const protection = checkFourAxisProtection({
      matchingRows,
      tier: source,
      role,
      requestedEffort: retryEffort.effort,
      modelEffort,
      modelEfforts: effortSet,
      effortPolicy,
      allowProtected: false,
    });
    if (protection?.ok === true) kept.push({ provider: candidate.provider, model: candidate.model });
  }
  return { sourceProtected: false, candidates: kept, allUnavailable, tier: source };
}

function sameGroupOrder(frozen, current, tier) {
  const field = tier === 'expert' ? 'experts' : 'executors';
  const before = frozen[field];
  const after = current?.[field];
  return before.length === after?.length && before.every((row, index) => samePair(row, after[index]));
}

/** Pair the host's scheduled and started records in one run and one step. */
function observeRetry(attempt, event) {
  const data = event.data;
  const state = attempt.hostRetry ??= { started: 0 };
  if (state.invalid) return;
  if (data.turn !== attempt.turn || data.step !== attempt.step || data.retry !== state.started + 1 ||
      typeof data.retryId !== 'string' || data.retryId === '') {
    state.invalid = true;
    return;
  }
  if (event.type === 'llm/retry') {
    const sample = attempt.lastRequest;
    // A missing sample leaves cumulative usage unknown, even if later retries report usage.
    if (state.pending || data.provider !== attempt.route.provider || data.mode !== 'normal' ||
        !Number.isSafeInteger(data.maxRetries) || data.maxRetries < MIN_HOST_RETRIES || data.retry > data.maxRetries ||
        typeof data.policyKey !== 'string' || data.policyKey === '' ||
        (state.started > 0 && (state.id !== data.retryId || state.policyKey !== data.policyKey || state.limit !== data.maxRetries)) ||
        !sample || sample.step !== data.step || sample.seq <= (state.lastStart ?? -1) || sample.usage === undefined) {
      state.invalid = true;
      return;
    }
    state.id = data.retryId;
    state.policyKey = data.policyKey;
    state.limit = data.maxRetries;
    state.pending = true;
  } else if (state.pending && state.id === data.retryId) {
    state.pending = false;
    state.started = data.retry;
    state.lastStart = event.seq;
  } else {
    state.invalid = true;
  }
}

function hostRetriesExhausted(attempt) {
  const { hostRetry, lastRequest, failure, step } = attempt;
  return !!hostRetry && !hostRetry.invalid && !hostRetry.pending && hostRetry.started >= MIN_HOST_RETRIES &&
    hostRetry.started === hostRetry.limit && failure.retryLimit === hostRetry.limit &&
    lastRequest?.step === step && lastRequest.seq > hostRetry.lastStart && lastRequest.usage !== undefined;
}

function matchesEnd(attempt) {
  return attempt.turn !== undefined && attempt.failure !== undefined &&
    attempt.terminal?.stopReason === 'error' && attempt.terminal.turn === attempt.turn &&
    attempt.failure.turn === attempt.turn && attempt.failure.step === attempt.step &&
    attempt.failure.code === attempt.terminal.code && RETRY_CODES.has(attempt.failure.code) &&
    !attempt.incomplete && !attempt.hasOutput && !attempt.routeChanged && !attempt.cancelled &&
    attempt.initialId !== undefined && attempt.usage !== undefined &&
    (!attempt.job.grouped || hostRetriesExhausted(attempt));
}

/** One observer per eligible parent. Child observation uses the plugin context, not the parent scope. */
export function installWatchdog({
  ctx, parent, config, nativeDefinition, modelGroups, availability,
  expertRoles, effortPolicy, revision, logger = ctx.logger, clock = globalThis, modelPool,
}) {
  void expertRoles;
  const poolKind = watchdogPoolKind(modelPool);
  const projections = ctx.get('sessionProjections');
  const agents = ctx.get('agents');
  const subagents = ctx.get('subagents');
  if (!(projections?.getProjections || projections?.snapshot) || !projections?.onChanged ||
      !agents?.get || !subagents?.namesOf) return undefined;
  const jobs = new Set();
  const pending = new Map();
  const runs = new Map();
  const children = new WeakMap();
  const sessions = new WeakMap();
  const released = new Map();
  const listeners = [];
  let closed = false;
  let parentSignal;
  let stopListeningParent;

  function onAbort(signal, callback) {
    if (!signal) return () => {};
    if (signal.aborted) callback();
    else signal.addEventListener('abort', callback, { once: true });
    return () => signal.removeEventListener('abort', callback);
  }

  function liveParent() {
    if (closed || agents.get(parent.id) !== parent || parent.ctx?.fiber?.uid === null) return false;
    try { parent.ctx?.fiber?.assertActive?.(); }
    catch { return false; }
    return true;
  }

  function valid(job) {
    return jobs.has(job) && !job.controller.signal.aborted && !parentSignal?.aborted &&
      liveParent() && readWatchdog(config).mode !== 'off';
  }

  /** 当前配置快照的 revision（每次从配置重算；读取失败返回 undefined）。 */
  function currentRevision() {
    if (typeof revision !== 'string' || revision === '') return undefined;
    try { return routingSnapshot(config).revision; } catch { return undefined; }
  }

  /** 任务记录与当前 revision 一致才算未漂移；完全没有 revision 信息（旧调用）时放行。 */
  function revisionIntact(job) {
    const tracked = typeof job.revision === 'string' && job.revision !== ''
      ? job.revision
      : (typeof revision === 'string' && revision !== '' ? revision : undefined);
    if (tracked === undefined) return true;
    const current = currentRevision();
    return typeof current === 'string' && current === tracked;
  }

  /** 改派目标行的显式配置档位（分组优先，legacy 走 fallbacks alternatives）。 */
  function candidateRowEffortForJob(job, candidate) {
    if (poolKind === 'pool') {
      const rows = Array.isArray(modelPool?.rows) ? modelPool.rows : [];
      const row = rows.find(item => item?.tier === job.modelTier && samePair(item, candidate));
      return row ? poolRowEffort(row) : undefined;
    }
    if (modelGroups && (job.tier === 'expert' || job.tier === 'executor')) {
      return candidateRowEffort(modelGroups, job.tier, candidate);
    }
    const alternatives = (readLive(config, 'fallbacks') ?? [])
      .flatMap(row => Array.isArray(row?.alternatives) ? row.alternatives : []);
    const row = alternatives.find(item => samePair(item, candidate));
    return rowEffortOf(row);
  }

  function stopTimer(record, key) {
    if (record[key] !== undefined) clock.clearTimeout(record[key]);
    record[key] = undefined;
  }

  function report(text) {
    if (!liveParent()) return;
    try { notice(parent, text); }
    catch { logger?.warn?.('dsh-swarm-system: could not deliver a monitoring notice'); }
  }

  function dropChild(attempt) {
    if (attempt.child) {
      children.delete(attempt.child);
      sessions.delete(attempt.child.session);
    }
    attempt.child = undefined;
    attempt.stopListeningChild?.();
    attempt.stopListeningChild = undefined;
    attempt.signal = undefined;
  }

  function unpend(attempt) {
    const siblings = pending.get(attempt.name);
    siblings?.delete(attempt);
    if (siblings?.size === 0) pending.delete(attempt.name);
    stopTimer(attempt, 'pendingTimer');
  }

  function dropAttempt(attempt) {
    unpend(attempt);
    if (attempt.key !== undefined) runs.delete(attempt.key);
    if (released.get(attempt.id) === attempt) released.delete(attempt.id);
    dropChild(attempt);
    attempt.args = undefined;
    stopTimer(attempt, 'attemptTimer');
    stopTimer(attempt, 'releaseTimer');
    stopTimer(attempt, 'graceTimer');
  }

  function clear(job) {
    if (!jobs.delete(job)) return;
    job.stopListeningCaller?.();
    dropAttempt(job.attempt);
    if (job.previous && job.previous !== job.attempt) dropAttempt(job.previous);
    job.previous = undefined;
    job.args = undefined;
    job.controller.abort();
  }

  function scheduleAttempt(job, args, route, name) {
    const attempt = { job, route, name, args: { ...args, name }, parentSeq: parent.session.seq, status: 'pending' };
    job.attempt = attempt;
    const siblings = pending.get(name) ?? new Set();
    if (siblings.size > 0) {
      // Keep reservations until their native receipts arrive or the deadline passes.
      for (const previous of siblings) previous.ambiguous = true;
      attempt.ambiguous = true;
    }
    siblings.add(attempt);
    pending.set(name, siblings);
    attempt.pendingTimer = clock.setTimeout(() => clear(job), LIMITS.pending);
    attempt.attemptTimer = clock.setTimeout(() => {
      if (valid(job)) report(`「${name}」的用量观察已到时限。请在子代理面板查看进度。`);
      clear(job);
    }, LIMITS.attempt);
    return attempt;
  }

  function begin(args, route, tier, exec, meta) {
    const policy = readWatchdog(config);
    if (!liveParent() || !tier || !samePair(route, route) || policy.mode === 'off' ||
        !policy.tiers.includes(tier) || exec.signal?.aborted) return undefined;
    if (poolKind === 'invalid') return undefined;
    const initial = { provider: route.provider, model: route.model };
    const nowMs = typeof clock.now === 'function' ? clock.now() : Date.now();
    const protectionOptions = effortPolicy === undefined ? undefined : {
      effortPolicy,
      role: meta?.role,
      protected: meta?.protected === true || meta?.effectiveProtected === true,
      effectiveProtected: meta?.effectiveProtected === true,
    };
    let candidates;
    let allUnavailable = false;
    let pooled = false;
    let modelTier;
    if (poolKind === 'pool') {
      // 统一模型池模式：候选只来自源任务同档的后续非受保护行；受保护源任务在 helper 内 fail-closed 为 []。
      pooled = true;
      modelTier = typeof meta?.modelTier === 'string' && meta.modelTier !== '' ? meta.modelTier : undefined;
      const plan = poolAutoRetryCandidates({
        modelPool,
        effortPolicy: meta?.effortPolicy ?? effortPolicy,
        role: meta?.role,
        tier: modelTier,
        initial,
        availability,
        protected: meta?.protected === true,
        effectiveProtected: meta?.effectiveProtected === true,
        nowMs,
      });
      candidates = plan.candidates;
      allUnavailable = plan.allUnavailable === true;
    } else if (modelGroups) {
      const picked = laterModels(modelGroups, tier, initial, availability, protectionOptions, nowMs);
      candidates = picked.candidates;
      allUnavailable = picked.allUnavailable === true;
    } else {
      const alternatives = (readLive(config, 'fallbacks') ?? [])
        .find(row => samePair(initial, row.primary))?.alternatives ?? [];
      const base = Array.isArray(alternatives) ? alternatives : [];
      const stripped = base.map(row => ({ provider: row.provider, model: row.model }));
      if (protectionOptions === undefined) candidates = stripped;
      else {
        const kept = filterCandidatesByProtection(stripped, (candidate) => {
          const row = base.find(item => samePair(item, candidate));
          return rowEffortOf(row);
        }, protectionOptions);
        const keys = new Set(kept.map(routeKey));
        candidates = stripped.filter(row => keys.has(routeKey(row)));
      }
    }
    if (allUnavailable) {
      logger?.warn?.('dsh-swarm-system: watchdog all candidates marked unavailable, falling back to config order');
    }
    const job = {
      id: shortId(), tier, policy: structuredClone(policy), initial,
      grouped: poolKind === 'pool' ? false : modelGroups !== undefined,
      pooled, modelTier,
      candidates: structuredClone(candidates), used: 0, total: 0,
      args: structuredClone(args), controller: new AbortController(), budgetReached: false,
      role: meta?.role, roleId: meta?.roleId ?? meta?.role?.id,
      protected: meta?.protected === true, effectiveProtected: meta?.effectiveProtected === true,
      reasons: Array.isArray(meta?.reasons) ? [...meta.reasons] : [],
      routeSource: meta?.routeSource, requestedEffort: meta?.requestedEffort,
      appliedEffort: meta?.appliedEffort, protectedBypassed: meta?.protectedBypassed === true,
      revision: meta?.revision !== undefined ? meta.revision : revision,
      effortPolicy: meta?.effortPolicy ?? effortPolicy,
      availabilityAllUnavailable: allUnavailable,
      heterogeneousReview: meta?.heterogeneousReview,
      heterogeneousReason: meta?.heterogeneousReason,
      executeAnchor: meta?.executeAnchor,
    };
    const name = typeof args.name === 'string' && NAME.test(args.name) && args.name !== 'lead' ? args.name : `sm-${job.id}`;
    jobs.add(job);
    const ticket = scheduleAttempt(job, args, initial, name);
    job.stopListeningCaller = onAbort(exec.signal, () => clear(job));
    return ticket;
  }

  function beginObservation(info) {
    if (!info.local || info.provider !== 'spawn' || info.parentSessionId !== parent.id) return;
    const previous = released.get(info.id);
    if (previous?.runId !== info.runId && previous) clear(previous.job);
    if (runs.has(endKey(info))) return;
    const child = agents.get(info.id);
    if (!child?.session || child.session.header?.parentSession !== parent.id) return;
    let name;
    try { name = subagents.namesOf(child).self; }
    catch { return; }
    const siblings = pending.get(name);
    if (siblings?.size !== 1) return;
    const [attempt] = siblings;
    if (attempt.ambiguous || attempt.child || !valid(attempt.job)) return;
    attempt.id = info.id;
    attempt.runId = info.runId;
    attempt.key = endKey(info);
    attempt.child = child;
    attempt.fromSeq = child.session.seq;
    runs.set(attempt.key, attempt);
    children.set(child, attempt);
    sessions.set(child.session, attempt);
  }

  function stillWorking(attempt) {
    return !attempt.waitForProgress && !attempt.cancelled && !attempt.incomplete && !attempt.routeChanged && !attempt.terminal &&
      !!attempt.child && agents.get(attempt.id) === attempt.child && attempt.child.status === 'running' &&
      attempt.signal && !attempt.signal.aborted && attempt.initialId && valid(attempt.job);
  }

  function sample(attempt) {
    if (!attempt.child) return;
    if (attempt.reportedUsage === undefined) {
      attempt.usage = undefined;
      return;
    }
    let observed;
    try { observed = sumUsage(projectionSnapshot(projections, attempt.child.session, ['tokenUsage']).values.tokenUsage); }
    catch { /* Unavailable or invalid observations cannot authorize an action. */ }
    if (observed === undefined || observed < attempt.reportedUsage) {
      attempt.usage = undefined;
      return;
    }
    attempt.peak = Math.max(attempt.peak ?? 0, observed);
    attempt.usage = attempt.peak;
    const job = attempt.job;
    const total = job.total + attempt.usage;
    if (!Number.isSafeInteger(total)) {
      attempt.usage = undefined;
      return;
    }
    if (!attempt.accepted || attempt.nudged || total < job.policy.warnTokens || !valid(job)) return;
    job.budgetReached = true;
    if (!stillWorking(attempt)) return;
    attempt.nudged = true;
    const signal = attempt.signal;
    const turn = attempt.turn;
    queueMicrotask(() => {
      if (!stillWorking(attempt) || attempt.signal !== signal || attempt.turn !== turn) return;
      attempt.noticeId = randomUUID();
      try { notice(attempt.child, REMINDER, attempt.noticeId); }
      catch {
        if (valid(job)) report(`请在子代理面板提醒「${attempt.name}」收尾。`);
        return;
      }
      attempt.status = 'nudged';
      if (job.policy.mode !== 'stop' || !stillWorking(attempt)) return;
      attempt.graceTimer = clock.setTimeout(() => {
        attempt.graceTimer = undefined;
        if (!stillWorking(attempt) || readWatchdog(config).mode !== 'stop') return;
        report(`「${attempt.name}」在宽限期后仍在进行。请在子代理面板停止。`);
      }, job.policy.graceMs);
    });
  }

  function finish(attempt, receipt) {
    if (!attempt || !jobs.has(attempt.job)) return;
    unpend(attempt);
    if (!valid(attempt.job) || attempt.ambiguous || !attempt.key || !attempt.catalogSeen ||
        receipt?.kind !== 'activation' || receipt.name !== attempt.name) {
      clear(attempt.job);
      return;
    }
    attempt.accepted = true;
    attempt.status = 'running';
    sample(attempt);
    if (attempt.ended) settle(attempt);
  }

  function routeRecorded(route) {
    try {
      const selection = ctx.get('subagentModelSelection');
      if (typeof selection?.allowedRoutes === 'function') {
        const routes = selection.allowedRoutes();
        return Array.isArray(routes) && routes.some(row => samePair(row, route));
      }
    } catch { return false; }
    try {
      const state = projections.stateOf?.(parent.session, 'subagentModelSelectionPolicy');
      return Array.isArray(state) && state.some(row => samePair(row, route));
    } catch { return false; }
  }

  function validRetry(job, candidate) {
    if (!valid(job) || job.budgetReached) return false;
    if (poolKind === 'invalid') return false;
    if (poolKind === 'pool') {
      // 统一模型池：自动改派固定 allowProtected:false；受保护源任务/受保护行/跨档/未知档一律不重试。
      if (job.tier === 'rescue' || job.pooled !== true) return false;
      if (job.protected === true || job.effectiveProtected === true) return false;
      if (job.role?.protected === true || job.role?.id === 'rescue' || job.roleId === 'rescue') return false;
      const activePolicy = job.effortPolicy;
      if (activePolicy === undefined || activePolicy === null) return false;
      const protectedTiers = Array.isArray(activePolicy.protectedTiers) ? activePolicy.protectedTiers : ['rescue'];
      if (typeof job.modelTier !== 'string' || job.modelTier === ''
        || !['fast', 'work', 'check', 'think'].includes(job.modelTier)
        || protectedTiers.includes(job.modelTier)) return false;
      if (!Array.isArray(job.candidates) || !job.candidates.some(row => samePair(row, candidate))) return false;
      if (!revisionIntact(job)) return false;
      const active = readWatchdog(config);
      if (active.mode !== 'retry' || !active.tiers.includes(job.tier) || job.used > active.maxRetries
        || job.total >= active.warnTokens) return false;
      const rows = Array.isArray(modelPool?.rows) ? modelPool.rows : [];
      const tierRows = rows.filter(row => row?.tier === job.modelTier && samePair(row, row));
      const at = tierRows.findIndex(row => samePair(row, job.initial));
      const candAt = tierRows.findIndex(row => samePair(row, candidate));
      if (at < 0 || candAt <= at) return false;
      if (tierRows[candAt]?.protected === true) return false;
      const current = typeof ctx.tools.executable === 'function'
        ? ctx.tools.executable('subagent', parent)
        : ctx.tools.get?.('subagent', parent);
      if (current !== nativeDefinition || !routeRecorded(candidate)) return false;
      try {
        const host = ctx.get('settings')?.describe().find(row => row.ns === HOST_SELECTION_ENTRY_ID)?.value;
        return host?.enabled === true && Array.isArray(host.allowedModels)
          && host.allowedModels.some(row => samePair(row, candidate));
      } catch { return false; }
    }
    if (job.tier === 'rescue' || job.protected === true || job.effectiveProtected === true) return false;
    const activePolicy = job.effortPolicy !== undefined ? job.effortPolicy : effortPolicy;
    if (activePolicy === null) return false;
    if (activePolicy !== undefined) {
      const role = job.role;
      if ((role?.id === 'rescue' || job.roleId === 'rescue') && activePolicy.protectRescueRole !== false) return false;
      if (role?.protected === true) return false;
      const rowEffort = candidateRowEffortForJob(job, candidate);
      const retryEffort = resolveRetryEffort({ role, candidateRowEffort: rowEffort });
      const modelEfforts = modelGroups && (job.tier === 'expert' || job.tier === 'executor')
        ? routeRowEfforts(modelGroups, candidate) : undefined;
      const protection = checkProtection({
        role, requestedEffort: retryEffort.effort, modelEffort: rowEffort,
        ...(Array.isArray(modelEfforts) ? { modelEfforts } : {}),
        effortPolicy: activePolicy, allowProtected: false,
      });
      if (protection.ok !== true) return false;
    }
    if (!revisionIntact(job)) return false;
    const active = readWatchdog(config);
    if (active.mode !== 'retry' || !active.tiers.includes(job.tier) || job.used > active.maxRetries ||
        job.total >= active.warnTokens) return false;
    const currentGroups = readModelGroups(config);
    if (job.grouped) {
      if (!sameGroupOrder(modelGroups, currentGroups, job.tier)) return false;
    } else {
      const currentChain = (readLive(config, 'fallbacks') ?? []).find(row => samePair(row.primary, job.initial))?.alternatives;
      if (currentGroups || candidate.provider !== job.initial.provider || !samePair(currentChain?.[job.used - 1], candidate)) return false;
    }
    const current = typeof ctx.tools.executable === 'function'
      ? ctx.tools.executable('subagent', parent)
      : ctx.tools.get?.('subagent', parent);
    if (current !== nativeDefinition || !routeRecorded(candidate)) return false;
    try {
      const host = ctx.get('settings')?.describe().find(row => row.ns === HOST_SELECTION_ENTRY_ID)?.value;
      return host?.enabled === true && host.allowedModels.some(row => samePair(row, candidate));
    } catch { return false; }
  }

  async function retry(job, previous, candidate) {
    const nextName = `sm-${job.id}-r${job.used}`;
    const failed = `「${previous.name}」失败。`;
    const manual = () => { if (valid(job)) report(`${failed}请在子代理面板确认是否重新派活。`); };
    try {
      if (!validRetry(job, candidate)) return manual();
      const models = await ctx.get('llm')?.listModels(candidate.provider, job.controller.signal);
      if (!models?.some(model => model.id === candidate.model) || !validRetry(job, candidate) ||
          agents.get(previous.id) !== undefined) return manual();
      const { reasoning_effort, ...original } = job.args;
      void reasoning_effort;
      // 改派不继承原档位：角色默认 > 目标行档位 > 省略；绝不升档到受保护档位。
      const candidateArgs = { ...original, ...candidate };
      const configured = candidateRowEffortForJob(job, candidate);
      const retryEffort = resolveRetryEffort({ role: job.role, candidateRowEffort: configured });
      if (retryEffort.effort !== undefined) candidateArgs.reasoning_effort = retryEffort.effort;
      else delete candidateArgs.reasoning_effort;
      // 跨异步步骤再次复算 revision：漂移立即放弃改派（不调用宿主）。
      if (!revisionIntact(job)) {
        logger?.warn?.('dsh-swarm-system: watchdog reroute abandoned ' + JSON.stringify({
          routeSource: 'fallback', protectedBypassed: false, reason: 'snapshot_drifted',
          requestedEffort: retryEffort.effort, appliedEffort: candidateArgs.reasoning_effort,
          ...(job.pooled ? { selectionSource: 'pool_retry', tier: job.modelTier, allowProtected: false } : {}),
        }));
        return manual();
      }
      const attempt = scheduleAttempt(job, candidateArgs, candidate, nextName);
      const startup = new AbortController();
      const stopForwarding = onAbort(job.controller.signal, () => startup.abort());
      const id = randomUUID();
      const requestedModel = `${candidate.provider}:${candidate.model}`;
      let attributionLogged = false;
      const logAttribution = (receipt) => {
        const observedModel = extractObservedModel(receipt);
        const modelApplied = observedModel === 'unknown' ? 'unknown' : observedModel;
        attributionLogged = true;
        logger?.info?.('dsh-swarm-system: watchdog reroute attribution ' + JSON.stringify({
          routeSource: 'fallback', protectedBypassed: false,
          requestedModel, observedModel, modelApplied,
          requestedEffort: retryEffort.effort, appliedEffort: candidateArgs.reasoning_effort,
          ...(job.pooled
            ? { selectionSource: 'pool_retry', poolSource: 'pool', tier: job.modelTier, allowProtected: false }
            : {}),
        }));
      };
      // 最终转发边界：控制字段一律不进入 JSON 参数。
      const forwardedArgs = { ...attempt.args };
      delete forwardedArgs.role;
      delete forwardedArgs.allow_protected;
      delete forwardedArgs.tier;
      delete forwardedArgs.approvalRef;
      delete forwardedArgs.approvalTasks;
      delete forwardedArgs.taskId;
      delete forwardedArgs.taskKey;
      let receipt;
      try {
        const batch = await ctx.tools.execute({ agent: parent, signal: startup.signal,
          calls: [{ id, name: 'subagent', arguments: JSON.stringify(forwardedArgs) }],
        });
        // Once the tool has returned, withdrawing monitoring must leave accepted work to the host.
        stopForwarding();
        const result = batch.results.find(entry => entry.callId === id)?.result;
        if (result && !result.isError) receipt = result.value;
        logAttribution(receipt);
        if (valid(job)) {
          if (receipt?.kind === 'activation' && receipt.name === nextName) report(`${failed}已接受改派「${nextName}」。`);
          else manual();
        }
      } catch {
        // 失败/抛错分支同样诚实归因：没有可信回执字段就记 unknown。
        if (!attributionLogged) logAttribution(undefined);
        if (valid(job)) report(`${failed}未收到改派确认。请先在子代理面板查看新任务是否已经启动。`);
      } finally {
        stopForwarding();
        finish(attempt, receipt);
      }
    } catch {
      manual();
    } finally {
      if (job.attempt === previous) clear(job);
    }
  }

  function settle(attempt) {
    if (!attempt.accepted || !attempt.ended || attempt.status === 'terminal') return;
    attempt.status = 'terminal';
    const job = attempt.job;
    const candidate = job.candidates[job.used];
    if (!valid(job) || !matchesEnd(attempt) || job.policy.mode !== 'retry' || job.budgetReached ||
        job.used >= job.policy.maxRetries || !candidate) {
      clear(job);
      return;
    }
    job.total += attempt.usage;
    if (!Number.isSafeInteger(job.total) || job.total >= job.policy.warnTokens) {
      clear(job);
      return;
    }
    job.used++;
    dropAttempt(attempt);
    // Keep only the prior generation id during the async decision.
    job.previous = attempt;
    released.set(attempt.id, attempt);
    attempt.releaseTimer = clock.setTimeout(() => clear(job), LIMITS.release);
    void retry(job, attempt, candidate).finally(() => {
      if (job.previous === attempt) job.previous = undefined;
      dropAttempt(attempt);
    });
  }

  function finishObservation(info) {
    const attempt = runs.get(endKey(info));
    if (!attempt || attempt.ended || info.parentSessionId !== parent.id) return;
    if (attempt.child !== undefined) attempt.incomplete = true;
    attempt.ended = true;
    stopTimer(attempt, 'graceTimer');
    attempt.terminal = { ...attempt.terminal, stopReason: info.stopReason };
    if (includesContent(info.lastAssistantMessage)) attempt.hasOutput = true;
    settle(attempt);
  }

  function onSessionEvent(session, event) {
    if (session === parent.session && event.type === 'subagent/catalog') {
      for (const attempt of pending.get(event.data.name) ?? []) {
        if (attempt.id === event.data.childId && event.seq >= attempt.parentSeq) attempt.catalogSeen = true;
      }
    }
    const attempt = sessions.get(session);
    if (!attempt || event.seq < attempt.fromSeq) return;
    if (attempt.job.grouped && (event.type === 'llm/retry' || event.type === 'llm/retry-started')) {
      observeRetry(attempt, event);
    }
    if (event.type === 'step/start' || event.type === 'llm/retry-started') {
      attempt.waitForProgress = false;
      sample(attempt);
    }
    if (event.type === 'tool/call') attempt.hasOutput = true;
    if (event.type === 'request/header' && !samePair(attempt.route, event.data.header?.config)) attempt.routeChanged = true;
    if (event.type === 'request/context' && !samePair(attempt.route, event.data)) attempt.routeChanged = true;
    if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      observeAssistant(attempt, event);
      sample(attempt);
    }
    if (event.type === 'turn/end') {
      const { turn, reason } = event.data;
      stopTimer(attempt, 'graceTimer');
      attempt.terminal = { turn, code: reason.kind === 'error' ? reason.error?.code : undefined };
    }
  }

  function onDispose({ agent }) {
    if (agent === parent) { dispose(); return; }
    const attempt = children.get(agent);
    if (!attempt) return;
    sample(attempt);
    if (attempt.signal?.aborted || !attempt.terminal) attempt.cancelled = true;
    stopTimer(attempt, 'graceTimer');
    dropChild(attempt);
    released.set(agent.id, attempt);
    attempt.releaseTimer = clock.setTimeout(() => clear(attempt.job), LIMITS.release);
  }

  function dispose() {
    if (closed) return;
    closed = true;
    for (const job of jobs) clear(job);
    stopListeningParent?.();
    parentSignal = undefined;
    for (const disposeListener of listeners.splice(0).reverse()) disposeListener?.();
  }

  function listen(context, event, callback, options) {
    listeners.push(context.on(event, callback, options));
  }
  listen(parent.ctx, 'subagent/start', beginObservation);
  listen(parent.ctx, 'subagent/end', finishObservation);
  listen(ctx, 'session/event', onSessionEvent, { global: true });
  listen(ctx, 'agent/disposed', onDispose, { global: true });
  listen(ctx, 'settings/document-updated', ns => {
    if (ns === CONFIG_ENTRY && readWatchdog(config).mode === 'off') for (const job of jobs) clear(job);
  });
  listen(ctx, 'agent/inbox/inserted', ({ agent, message }) => {
    const attempt = children.get(agent);
    if (!attempt || message.id === attempt.noticeId) return;
    if (attempt.initialId === undefined && message.source?.kind === 'user' && !message.source.rpcId) attempt.initialId = message.id;
    else clear(attempt.job);
  }, { global: true });
  listen(ctx, 'agent/pre-step', ({ agent, turn, step, signal, modelSelection }, next) => {
    if (agent === parent && parentSignal !== signal) {
      stopListeningParent?.();
      parentSignal = signal;
      stopListeningParent = onAbort(signal, () => { for (const job of jobs) clear(job); });
    }
    const attempt = children.get(agent);
    if (attempt) {
      if (attempt.turn !== undefined && attempt.turn !== turn) clear(attempt.job);
      else {
        attempt.turn = turn;
        if (attempt.step !== step) attempt.hostRetry = undefined;
        attempt.step = step;
        if (!samePair(attempt.route, modelSelection)) attempt.routeChanged = true;
        if (attempt.signal !== signal) {
          attempt.stopListeningChild?.();
          attempt.signal = signal;
          attempt.stopListeningChild = onAbort(signal, () => clear(attempt.job));
        }
      }
    }
    return next();
  }, { global: true });
  listen(ctx, 'agent/request-error', ({ agent, turn, step, provider, failure, retryPolicy }, next) => {
    const attempt = children.get(agent);
    if (attempt) {
      if (provider !== attempt.route.provider) attempt.routeChanged = true;
      const retryLimit = retryPolicy?.mode === 'normal' && retryPolicy.retryableCodes?.includes(failure?.code)
        ? retryPolicy.maxRetries : undefined;
      attempt.failure = { turn, step, code: failure?.code, retryLimit };
    }
    return next();
  }, { global: true });
  listeners.push(projections.onChanged((session, key) => {
    const attempt = sessions.get(session);
    if (key === 'tokenUsage' && attempt) sample(attempt);
  }));

  return { begin, finish, dispose };
}
