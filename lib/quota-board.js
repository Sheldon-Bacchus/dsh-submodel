/**
 * dsh-swarm-system / quota-board.js —— 运行时只读适配器：直读 `dsh-quota-board` 本地快照。
 *
 * 契约对齐 sws/packages/dsh-quota-board/CONTRACT.md（schemaVersion: 1）：
 * - 路径优先级：options.snapshotPath > process.env.DSH_QUOTA_BOARD_SNAPSHOT
 *   > path.join(DSH_HOME || ~/.dsh, 'dsh-quota-board', 'snapshot.json')。
 * - 严格白名单投影，绝不保留或输出任何 token/cookie/secret 字段。
 * - 快照缺失、损坏、过期、stale 或刷新失败 → 标为 `unknown`（绝不瞎熔断误杀）。
 * - 新鲜、精确、同账号 `unavailable` / `http429` / 剩余 <= 0 → `quotaTrusted: true, quotaStatus: 'unavailable'`。
 *
 * @module dsh-swarm-system/quota-board
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeModelProfiles } from './profile-adapter.js';

export const DEFAULT_SNAPSHOT_MAX_AGE_MS = 5 * 60_000;
export const TIGHT_REMAINING_THRESHOLD = 0.2;

const NON_EMPTY = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

/** 解析 `dsh-quota-board` 快照路径（只读，不创建目录）。 */
export function resolveQuotaBoardSnapshotPath(options = {}) {
  const explicit = NON_EMPTY(options.snapshotPath);
  if (explicit) return explicit;
  const env = options.env ?? process.env;
  const override = NON_EMPTY(env?.DSH_QUOTA_BOARD_SNAPSHOT);
  if (override) return override;
  const dshHome = NON_EMPTY(env?.DSH_HOME) ?? path.join(os.homedir(), '.dsh');
  return path.join(dshHome, 'dsh-quota-board', 'snapshot.json');
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function minRemainingFraction(windows) {
  if (!windows || typeof windows !== 'object') return undefined;
  let min;
  for (const key of ['fiveHour', 'weekly', 'monthly']) {
    const frac = windows[key]?.remainingFraction;
    if (typeof frac === 'number' && Number.isFinite(frac) && frac >= 0 && frac <= 1) {
      if (min === undefined || frac < min) min = frac;
    }
  }
  return min;
}

function deriveQuotaStatus(entry, minRemaining, isFresh) {
  // 先判过期 / 刷新失败 / unknown，绝不让 refreshFailed 或网络错误伴随 remainingFraction:0 误熔断。
  if (!isFresh || entry?.refreshFailed === true || entry?.status === 'unknown') return 'unknown';
  if (entry?.status === 'unavailable' || entry?.errorCode === 'http429') return 'unavailable';
  if (entry?.errorCode) return 'unknown';
  if (minRemaining !== undefined && minRemaining <= 0) return 'unavailable';
  if (minRemaining !== undefined && minRemaining <= TIGHT_REMAINING_THRESHOLD) return 'tight';
  if (entry?.status === 'available' || minRemaining !== undefined) return 'available';
  return 'unknown';
}

function collectProviderEntries(raw) {
  const list = [];
  if (Array.isArray(raw?.providers)) {
    for (const item of raw.providers) {
      if (item && typeof item === 'object' && NON_EMPTY(item.provider)) list.push(item);
    }
  } else if (raw?.providers && typeof raw.providers === 'object') {
    for (const [provider, item] of Object.entries(raw.providers)) {
      if (item && typeof item === 'object') list.push({ ...item, provider: NON_EMPTY(item.provider) ?? provider });
    }
  }
  return list;
}

function sanitizeWindow(win) {
  if (!win || typeof win !== 'object') return undefined;
  const remainingFraction = typeof win.remainingFraction === 'number'
    && Number.isFinite(win.remainingFraction) && win.remainingFraction >= 0 && win.remainingFraction <= 1
    ? win.remainingFraction : null;
  const windowSeconds = typeof win.windowSeconds === 'number' && Number.isFinite(win.windowSeconds)
    ? win.windowSeconds : null;
  const resetTimeIso = NON_EMPTY(win.resetTimeIso) ?? null;
  return {
    ...(NON_EMPTY(win.label) ? { label: NON_EMPTY(win.label) } : {}),
    remainingFraction,
    windowSeconds,
    resetTimeIso,
    benched: win.benched === true,
  };
}

/**
 * 纯函数解析 `ExternalQuotaBoardSnapshot`（schemaVersion: 1），按路由展开为 `ModelProfile` Map。
 *
 * @param {object} raw - 快照 JSON 对象。
 * @param {{
 *   routes?: Array<{ provider: string, model: string, accountGeneration?: string }>,
 *   nowMs?: number,
 *   maxAgeMs?: number,
 *   expectedAccountGeneration?: string,
 *   expectedAccountGenerations?: Record<string, string>|Map<string, string>,
 * }} [options]
 */
export function parseQuotaBoardSnapshot(raw, options = {}) {
  const maxAgeMs = typeof options.maxAgeMs === 'number' && Number.isFinite(options.maxAgeMs) && options.maxAgeMs > 0
    ? options.maxAgeMs : DEFAULT_SNAPSHOT_MAX_AGE_MS;
  const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : undefined;

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, status: 'unknown', reason: 'snapshot_not_object', providers: new Map(), profiles: new Map() };
  }
  if (raw.schemaVersion !== 1) {
    return { ok: false, status: 'unknown', reason: 'snapshot_schema_unsupported', providers: new Map(), profiles: new Map() };
  }

  const providers = new Map();
  for (const entry of collectProviderEntries(raw)) {
    const provider = NON_EMPTY(entry.provider);
    if (!provider) continue;
    const observedAt = parseTimestampMs(entry.observedAt);
    // 区分字段缺失与显式解析失败：显式提供但不可解析的 validUntil 保持 undefined，绝不回退默认窗口。
    const validUntil = entry.validUntil !== undefined
      ? parseTimestampMs(entry.validUntil)
      : (observedAt !== undefined ? observedAt + maxAgeMs : undefined);
    const hasFreshClock = nowMs !== undefined && observedAt !== undefined && validUntil !== undefined;
    const isFresh = hasFreshClock
      && entry.stale !== true
      && entry.refreshFailed !== true
      && observedAt <= nowMs + 60_000
      && validUntil > Math.max(nowMs, observedAt)
      && (nowMs - observedAt) <= maxAgeMs;
    const windows = entry.windows && typeof entry.windows === 'object'
      ? {
        ...(entry.windows.fiveHour ? { fiveHour: sanitizeWindow(entry.windows.fiveHour) } : {}),
        ...(entry.windows.weekly ? { weekly: sanitizeWindow(entry.windows.weekly) } : {}),
        ...(entry.windows.monthly ? { monthly: sanitizeWindow(entry.windows.monthly) } : {}),
      }
      : undefined;
    const minRemaining = minRemainingFraction(windows);
    const quotaStatus = deriveQuotaStatus(entry, minRemaining, isFresh);
    providers.set(provider, Object.freeze({
      provider,
      status: quotaStatus,
      source: NON_EMPTY(entry.source) ?? 'missing',
      observedAt: observedAt ?? null,
      validUntil: validUntil ?? null,
      fresh: isFresh,
      stale: entry.stale === true || (hasFreshClock && ((nowMs - observedAt) > maxAgeMs || validUntil <= nowMs)),
      healthyAccounts: Number.isInteger(entry.healthyAccounts) ? entry.healthyAccounts : null,
      totalAccounts: Number.isInteger(entry.totalAccounts) ? entry.totalAccounts : null,
      plan: NON_EMPTY(entry.plan) ?? null,
      // 绝不从顶层 raw.accountGeneration 跨渠道借用代次。
      accountGeneration: NON_EMPTY(entry.accountGeneration) ?? undefined,
      remainingFraction: minRemaining,
      windows,
      errorCode: NON_EMPTY(entry.errorCode) ?? null,
    }));
  }

  const modelWindows = new Map();
  if (raw.models && typeof raw.models === 'object' && !Array.isArray(raw.models)) {
    for (const [key, entry] of Object.entries(raw.models)) {
      if (!entry || typeof entry !== 'object') continue;
      // 区分字段缺失与显式解析失败：模型显式提供但不可解析的 observedAt/validUntil 绝不回退顶层或默认窗口。
      const observedAt = entry.observedAt !== undefined
        ? parseTimestampMs(entry.observedAt)
        : parseTimestampMs(raw.observedAt);
      const validUntil = entry.validUntil !== undefined
        ? parseTimestampMs(entry.validUntil)
        : (observedAt !== undefined ? observedAt + maxAgeMs : undefined);
      const isFresh = nowMs !== undefined && observedAt !== undefined
        && validUntil !== undefined
        && entry.stale !== true
        && entry.refreshFailed !== true
        && observedAt <= nowMs + 60_000
        && validUntil > Math.max(nowMs, observedAt)
        && (nowMs - observedAt) <= maxAgeMs;
      const windows = entry.windows && typeof entry.windows === 'object'
        ? {
          ...(entry.windows.fiveHour ? { fiveHour: sanitizeWindow(entry.windows.fiveHour) } : {}),
          ...(entry.windows.weekly ? { weekly: sanitizeWindow(entry.windows.weekly) } : {}),
          ...(entry.windows.monthly ? { monthly: sanitizeWindow(entry.windows.monthly) } : {}),
        }
        : undefined;
      const minRemaining = minRemainingFraction(windows ?? { fiveHour: entry });
      const quotaStatus = deriveQuotaStatus(entry, minRemaining, isFresh);
      modelWindows.set(key, {
        status: quotaStatus,
        observedAt,
        validUntil,
        fresh: isFresh,
        accountGeneration: NON_EMPTY(entry.accountGeneration) ?? undefined,
        remainingFraction: minRemaining,
        windows,
        errorCode: NON_EMPTY(entry.errorCode) ?? null,
      });
    }
  }

  const expectedGenMap = options.expectedAccountGenerations;
  const expectedGenFor = (provider, model) => {
    const key = `${provider}:${model}`;
    if (expectedGenMap instanceof Map) {
      if (expectedGenMap.has(key)) return expectedGenMap.get(key);
      if (expectedGenMap.has(provider)) return expectedGenMap.get(provider);
    } else if (expectedGenMap && typeof expectedGenMap === 'object') {
      if (Object.prototype.hasOwnProperty.call(expectedGenMap, key)) return expectedGenMap[key];
      if (Object.prototype.hasOwnProperty.call(expectedGenMap, provider)) return expectedGenMap[provider];
    }
    return options.expectedAccountGeneration;
  };

  const records = [];
  const routes = Array.isArray(options.routes) ? options.routes : [];
  for (const route of routes) {
    const provider = NON_EMPTY(route?.provider);
    const model = NON_EMPTY(route?.model);
    if (!provider || !model) continue;
    const key = `${provider}:${model}`;
    const prov = providers.get(provider);
    const mod = modelWindows.get(key);
    const expGen = expectedGenFor(provider, model);
    const provMatches = Boolean(prov?.accountGeneration && (!expGen || prov.accountGeneration === expGen));
    const modMatches = Boolean(mod?.accountGeneration && (!expGen || mod.accountGeneration === expGen));
    // 当 provider 级已新鲜确认 unavailable 且代次可信匹配，而模型级未匹配或未新鲜确认 unavailable 时，保留 provider 级见底判断。
    const provUnavailableTrusted = prov?.fresh === true && prov.status === 'unavailable' && provMatches;
    const modUnavailableTrusted = mod?.fresh === true && mod.status === 'unavailable' && modMatches;
    const picked = (provUnavailableTrusted && !modUnavailableTrusted)
      ? prov
      : ((mod && mod.status !== 'unknown' && (modMatches || !provMatches)) ? mod : (prov ?? mod));
    if (!picked) continue;
    // 严格只信快照自身声明的 accountGeneration；绝不伪造 'default'、不跨层级借用、不信调用方 route 传入。
    const acctGen = picked.accountGeneration;
    if (picked.observedAt === null || picked.observedAt === undefined || picked.validUntil === null || picked.validUntil === undefined) {
      records.push({
        provider,
        model,
        source: 'dsh-quota-board',
        quotaStatus: 'unknown',
        ...(acctGen ? { accountGeneration: acctGen } : {}),
      });
      continue;
    }
    records.push({
      provider,
      model,
      source: 'dsh-quota-board',
      quotaStatus: picked.status,
      ...(picked.remainingFraction !== undefined ? { remainingFraction: picked.remainingFraction } : {}),
      ...(acctGen ? { accountGeneration: acctGen } : {}),
      observedAt: picked.observedAt,
      validUntil: picked.validUntil,
    });
  }

  const profiles = mergeModelProfiles(records, {
    nowMs,
    expectedAccountGeneration: options.expectedAccountGeneration,
    expectedAccountGenerations: options.expectedAccountGenerations,
  });

  return {
    ok: true,
    status: 'ready',
    schemaVersion: 1,
    generatedAt: parseTimestampMs(raw.generatedAt ?? raw.observedAt) ?? null,
    providers,
    profiles,
  };
}

/**
 * 读取本地 `dsh-quota-board` 快照文件；任何 IO/JSON/schema 故障一律降级为 `unknown`，绝不抛错。
 */
export function readQuotaBoardSnapshot(options = {}) {
  const snapshotPath = resolveQuotaBoardSnapshotPath(options);
  const readFile = options.readFileSync ?? fs.readFileSync;
  let text;
  try {
    text = readFile(snapshotPath, 'utf8');
  } catch (err) {
    return {
      ok: false,
      status: 'unknown',
      reason: err?.code === 'ENOENT' ? 'snapshot_missing' : 'snapshot_read_error',
      snapshotPath,
      providers: new Map(),
      profiles: new Map(),
    };
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      ok: false,
      status: 'unknown',
      reason: 'snapshot_invalid_json',
      snapshotPath,
      providers: new Map(),
      profiles: new Map(),
    };
  }
  const parsed = parseQuotaBoardSnapshot(raw, {
    ...options,
    nowMs: options.nowMs ?? Date.now(),
  });
  return { ...parsed, snapshotPath };
}

/** 从真实宿主调用错误判定是否为明确的 429 / 额度耗尽（绝不靠模型自猜）。 */
export function evaluateErrorQuotaExhausted(errorLike) {
  const status = errorLike?.status ?? errorLike?.statusCode ?? errorLike?.response?.status;
  const code = String(errorLike?.code ?? errorLike?.errorCode ?? '').toLowerCase();
  const msg = String(errorLike?.message ?? errorLike ?? '').toLowerCase();
  if (status === 429 || code === 'http429' || code === 'rate_limit_exceeded' || code === 'quota_exceeded' || code === 'insufficient_quota') {
    return { exhausted: true, reason: status === 429 ? 'http_429' : code };
  }
  if (/\b429\b|rate[ _-]?limit|quota[ _-]?(?:exceeded|exhausted)|insufficient[ _-]?quota|credit balance is too low|usage limit reached/iu.test(msg)) {
    return { exhausted: true, reason: 'provider_quota_error' };
  }
  return { exhausted: false };
}

/** 供卡片与设置页展示的简明额度健康徽章。 */
export function quotaHealthBadge(profile) {
  if (!profile || profile.quotaTrusted !== true || profile.fresh !== true) {
    return { state: 'unknown', labelZh: '额度未知', labelEn: 'Unknown' };
  }
  if (profile.quotaStatus === 'unavailable') {
    return { state: 'exhausted', labelZh: '额度见底', labelEn: 'Exhausted' };
  }
  if (profile.quotaStatus === 'tight') {
    return { state: 'tight', labelZh: '额度吃紧', labelEn: 'Tight' };
  }
  if (profile.quotaStatus === 'available') {
    return { state: 'exact', labelZh: '额度充足', labelEn: 'Available' };
  }
  return { state: 'unknown', labelZh: '额度未知', labelEn: 'Unknown' };
}
