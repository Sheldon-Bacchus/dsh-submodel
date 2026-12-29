/**
 * dsh-swarm-system / strike-tracker.js —— 硬计数 `2-Strike` 失败升级跟踪器（零 runtime import）。
 *
 * 规则：
 * - 只计入 `outcome === 'confirmed_failed'` 且 `attemptId` 不同的真实确认失败；
 * - 相同 `attemptId` 重复上报幂等忽略，不重复计次；
 * - `timeout` / `no_receipt` / `indeterminate` 绝不计入 strike，只记入待对账（`pendingReconciliation`）；
 * - 达到 `maxStrikes`（默认 2）或连续 2 次命中同一非空 `errorSignature` → 返回 `escalated: true`
 *   及 4 个弹窗决策项（同档换别家 / 升一档 / 单次授权救火档 / 停下来自己看）。
 *
 * @module dsh-swarm-system/strike-tracker
 */

export const TWO_STRIKE_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'retry_same_tier_other',
    label: '同档换别家再试 1 次',
    description: '保持当前档位，避开已失败路由，换另一家渠道重试 1 次',
  }),
  Object.freeze({
    id: 'step_up_one_tier',
    label: '升一档试 1 次',
    description: '临时上调一个非救火档位重试 1 次（不开启救火档）',
  }),
  Object.freeze({
    id: 'rescue_once',
    label: '开救火档（单次授权）',
    description: '签发一次性 approvalRef，仅本次允许调用救火档/受保护档',
  }),
  Object.freeze({
    id: 'stop_for_user',
    label: '停下来我自己看',
    description: '不再自动重试，保留全部失败摘要交给你处理',
  }),
]);

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function defaultState() {
  return {
    nextSeq: 1,
    lastCompletedSeq: 0,
    attemptSeq: new Map(),
    finalizedAttempts: new Set(),
    pendingAttempts: new Map(),
    confirmedFailures: [],
    pendingReconciliation: [],
    lastSignature: undefined,
    consecutiveSameSignature: 0,
    escalated: false,
    escalationReason: undefined,
  };
}

function activeFailures(state) {
  return state.confirmedFailures.filter((item) => (item.seq ?? 0) > state.lastCompletedSeq);
}

function recomputeFailureState(state, threshold) {
  // 按尝试发起顺序重算连续相同错误签名，防止延迟对账乱序导致提前升级。
  state.confirmedFailures.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  // 仅统计晚于最近完成序号 lastCompletedSeq 的确认失败，防止旧完成抹掉新失败或旧失败计入新一轮。
  const active = activeFailures(state);
  let lastSig;
  let consec = 0;
  let hitRepeat = false;
  for (const item of active) {
    if (item.errorSignature && item.errorSignature === lastSig) {
      consec += 1;
    } else {
      lastSig = item.errorSignature;
      consec = item.errorSignature ? 1 : 0;
    }
    if (consec >= 2) hitRepeat = true;
  }
  state.lastSignature = lastSig;
  state.consecutiveSameSignature = consec;
  if (hitRepeat) {
    state.escalated = true;
    state.escalationReason = 'repeated_error_signature';
  } else if (active.length >= threshold) {
    state.escalated = true;
    state.escalationReason = 'two_strikes';
  } else {
    state.escalated = false;
    state.escalationReason = undefined;
  }
}

/**
 * 创建 `2-Strike` 硬计数器实例。
 * @param {{ maxStrikes?: number }} [options]
 */
export function createStrikeTracker({ maxStrikes = 2 } = {}) {
  const threshold = Number.isInteger(maxStrikes) && maxStrikes >= 1 ? maxStrikes : 2;
  const tasks = new Map();

  const ensure = (taskKey) => {
    const key = nonEmpty(taskKey);
    if (!key) throw new TypeError('taskKey must be a non-empty string');
    if (!tasks.has(key)) tasks.set(key, defaultState());
    return { key, state: tasks.get(key) };
  };

  function buildSummary(key, state) {
    const active = activeFailures(state);
    const parts = active.map((item, idx) => (
      `#${idx + 1} ${item.route || 'unknown'}${item.errorSignature ? ` [${item.errorSignature}]` : ''}${item.reason ? `: ${item.reason}` : ''}`
    ));
    return {
      taskKey: key,
      strikeCount: active.length,
      pendingReconciliationCount: state.pendingReconciliation.length,
      escalated: state.escalated,
      reason: state.escalationReason,
      distinctAttempts: active.map((item) => item.attemptId),
      attempts: active.map((item) => ({ ...item })),
      pendingReconciliation: state.pendingReconciliation.map((item) => ({ ...item })),
      summary: parts.join(' | '),
      options: state.escalated ? TWO_STRIKE_OPTIONS : [],
    };
  }

  /**
   * 记录一次尝试结果。
   * @param {{
   *   taskKey: string,
   *   attemptId: string,
   *   outcome: 'confirmed_failed' | 'timeout' | 'no_receipt' | 'indeterminate' | 'completed',
   *   provider?: string,
   *   model?: string,
   *   tier?: string,
   *   errorSignature?: string,
   *   reason?: string,
   *   timestampMs?: number,
   * }} event
   */
  function record(event = {}) {
    const { key, state } = ensure(event.taskKey);
    const attemptId = nonEmpty(event.attemptId);
    if (!attemptId) throw new TypeError('attemptId must be a non-empty string');

    if (state.finalizedAttempts.has(attemptId)) {
      return { ...buildSummary(key, state), duplicate: true };
    }

    const outcome = event.outcome;
    const wasPending = state.pendingAttempts.has(attemptId);
    if (wasPending && (outcome === 'timeout' || outcome === 'no_receipt' || outcome === 'indeterminate')) {
      return { ...buildSummary(key, state), duplicate: true, pendingOnly: true };
    }

    const route = event.provider && event.model ? `${event.provider}:${event.model}` : (nonEmpty(event.route) ?? undefined);
    let seq = state.attemptSeq.get(attemptId);
    if (seq === undefined) {
      seq = state.nextSeq;
      state.nextSeq += 1;
      state.attemptSeq.set(attemptId, seq);
    }
    const entry = {
      seq,
      attemptId,
      outcome,
      route,
      tier: nonEmpty(event.tier),
      errorSignature: nonEmpty(event.errorSignature),
      reason: nonEmpty(event.reason),
      timestampMs: typeof event.timestampMs === 'number' && Number.isFinite(event.timestampMs) ? event.timestampMs : undefined,
    };

    // 待对账记录收到真实终态时，先移除待对账状态再按终态对账入账。
    const clearPending = () => {
      if (!wasPending) return false;
      state.pendingAttempts.delete(attemptId);
      const idx = state.pendingReconciliation.findIndex((item) => item.attemptId === attemptId);
      if (idx >= 0) state.pendingReconciliation.splice(idx, 1);
      return true;
    };

    if (outcome === 'completed') {
      const reconciled = clearPending();
      // 保留 finalizedAttempts 与其余 pendingAttempts，仅推进 lastCompletedSeq 并重算活跃失败。
      state.finalizedAttempts.add(attemptId);
      if (seq > state.lastCompletedSeq) state.lastCompletedSeq = seq;
      recomputeFailureState(state, threshold);
      return {
        ...buildSummary(key, state),
        reset: true,
        duplicate: false,
        ...(reconciled ? { reconciled: true } : {}),
      };
    }

    if (outcome === 'timeout' || outcome === 'no_receipt' || outcome === 'indeterminate') {
      // 超时或无回执绝不计入 strike，标记待对账，禁止盲重试或乱升档。
      state.pendingAttempts.set(attemptId, entry);
      state.pendingReconciliation.push(entry);
      return { ...buildSummary(key, state), duplicate: false, pendingOnly: true };
    }

    if (outcome === 'confirmed_failed') {
      const reconciled = clearPending();
      state.finalizedAttempts.add(attemptId);
      state.confirmedFailures.push(entry);
      recomputeFailureState(state, threshold);
      return { ...buildSummary(key, state), duplicate: false, ...(reconciled ? { reconciled: true } : {}) };
    }

    throw new TypeError(`unsupported outcome: ${String(outcome)}`);
  }

  function inspect(taskKey) {
    const key = nonEmpty(taskKey);
    if (!key || !tasks.has(key)) {
      return {
        taskKey: key ?? '',
        strikeCount: 0,
        pendingReconciliationCount: 0,
        escalated: false,
        reason: undefined,
        distinctAttempts: [],
        attempts: [],
        pendingReconciliation: [],
        summary: '',
        options: [],
      };
    }
    return buildSummary(key, tasks.get(key));
  }

  function reset(taskKey) {
    const key = nonEmpty(taskKey);
    if (!key) return false;
    return tasks.delete(key);
  }

  function snapshot() {
    const out = {};
    for (const [key, state] of tasks.entries()) out[key] = buildSummary(key, state);
    return out;
  }

  return { record, inspect, reset, snapshot };
}
