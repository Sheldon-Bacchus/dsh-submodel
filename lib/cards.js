/**
 * dsh-swarm-system / cards.js —— 纯函数层：推荐协作卡片、写入范围归一化与冲突检测、零激活预览。
 *
 * 零 runtime import、无副作用、不访问宿主或文件系统，可直接用纯函数单测驱动。
 *
 * @module dsh-swarm-system/cards
 */

/** 允许的卡片执行模式。 */
export const CARD_MODES = Object.freeze(['serial', 'partial_parallel', 'parallel']);

/** 允许的槽位触发条件。 */
export const SLOT_WHEN_VALUES = Object.freeze(['always', 'blocked_and_authorized']);

const CARD_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/;
const SLOT_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/;
const ROLE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const SCOPE_PARAM_PATTERN = /^\$[a-zA-Z][a-zA-Z0-9_-]*$/;
const GLOB_CHAR_PATTERN = /[*?[\]{}]/;
const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:/;
const CONTROL_CHAR_PATTERN = /\p{Cc}/u;

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isScopeParam = (value) => typeof value === 'string' && SCOPE_PARAM_PATTERN.test(value);

function freezeSlot(slot) {
  return Object.freeze({
    ...slot,
    writeScopes: Object.freeze([...slot.writeScopes]),
    blockedBy: Object.freeze([...slot.blockedBy]),
  });
}

function freezeCard(card) {
  return Object.freeze({
    ...card,
    slots: Object.freeze(card.slots.map(freezeSlot)),
  });
}

/** 内置 4 张推荐蜂群协作卡片（侦察小队 / 单兵开发 / 前后端并行队 / 高危攻坚队）；不含任何私有路由名或本机路径。 */
export const DEFAULT_TEAM_CARDS = Object.freeze([
  freezeCard({
    id: 'card-research',
    name: '侦察小队',
    nameEn: 'Scout Squad',
    description: '只读调研小队（1 人串行，2–3 人并行）。',
    mode: 'serial',
    builtIn: true,
    slots: [
      {
        slotId: 'researcher',
        role: 'researcher',
        count: 1,
        minCount: 1,
        maxCount: 3,
        when: 'always',
        writeScopes: [],
        blockedBy: [],
      },
    ],
  }),
  freezeCard({
    id: 'card-single-impl',
    name: '单兵开发',
    nameEn: 'Solo Build',
    description: '单人实现后接只读验证者复核。',
    mode: 'serial',
    builtIn: true,
    slots: [
      {
        slotId: 'implementer',
        role: 'implementer',
        count: 1,
        when: 'always',
        writeScopes: ['$module'],
        blockedBy: [],
      },
      {
        slotId: 'verifier',
        role: 'verifier',
        count: 1,
        when: 'always',
        writeScopes: [],
        blockedBy: ['implementer'],
      },
    ],
  }),
  freezeCard({
    id: 'card-parallel-dev',
    name: '前后端并行队',
    nameEn: 'FE/BE Parallel Squad',
    description: '前后端并行开发，经把关档整合收口后由军师档独立审阅。',
    mode: 'partial_parallel',
    builtIn: true,
    slots: [
      {
        slotId: 'frontend',
        role: 'frontend',
        count: 1,
        when: 'always',
        writeScopes: ['$frontend'],
        blockedBy: [],
      },
      {
        slotId: 'backend',
        role: 'backend',
        count: 1,
        when: 'always',
        writeScopes: ['$backend'],
        blockedBy: [],
      },
      {
        slotId: 'integrator',
        role: 'integrator',
        count: 1,
        when: 'always',
        writeScopes: ['$integration'],
        blockedBy: ['frontend', 'backend'],
      },
      {
        slotId: 'reviewer',
        role: 'reviewer',
        count: 1,
        when: 'always',
        writeScopes: [],
        blockedBy: ['integrator'],
      },
    ],
  }),
  freezeCard({
    id: 'card-high-risk-review',
    name: '高危攻坚队',
    nameEn: 'High-Risk Strike Team',
    description: '军师规划 + 独立审阅串行，救火档仅在卡死且获单次授权后启动。',
    mode: 'serial',
    builtIn: true,
    slots: [
      {
        slotId: 'planner',
        role: 'planner',
        count: 1,
        when: 'always',
        writeScopes: [],
        blockedBy: [],
      },
      {
        slotId: 'reviewer',
        role: 'reviewer',
        count: 1,
        when: 'always',
        writeScopes: [],
        blockedBy: ['planner'],
      },
      {
        slotId: 'rescue',
        role: 'rescue',
        count: 1,
        when: 'blocked_and_authorized',
        writeScopes: [],
        blockedBy: ['reviewer'],
      },
    ],
  }),
]);

/**
 * 归一化相对写入范围路径，拒绝绝对路径、盘符、UNC、父目录穿越、控制字符与通配符。
 * `$name` 形式是作用域占位符参数，不是文件系统路径，在此直接拒绝。
 *
 * @param {string} rawScope
 * @param {{ caseSensitive?: boolean }} [options]
 * @returns {{ ok: true, normalized: string } | { ok: false, code: 'write_scope_invalid', reason: string }}
 */
export function normalizeWriteScope(rawScope, { caseSensitive = false } = {}) {
  const fail = (reason) => ({ ok: false, code: 'write_scope_invalid', reason });
  if (typeof rawScope !== 'string') return fail('write scope must be a string');
  if (CONTROL_CHAR_PATTERN.test(rawScope)) return fail('write scope must not contain control characters');

  const trimmed = rawScope.trim();
  if (trimmed === '') return fail('write scope must not be empty');
  if (SCOPE_PARAM_PATTERN.test(trimmed)) return fail('placeholder parameter is not a filesystem path');
  if (GLOB_CHAR_PATTERN.test(trimmed)) return fail('write scope must not contain glob characters');
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return fail('UNC paths are not allowed');
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return fail('absolute paths are not allowed');
  if (WINDOWS_DRIVE_PATTERN.test(trimmed)) return fail('Windows drive-letter paths are not allowed');

  const unified = trimmed.replace(/\\/g, '/').replace(/\/+/g, '/');
  const rawSegments = unified.split('/');
  const segments = [];
  for (const segment of rawSegments) {
    if (segment === '..') return fail('parent directory traversal ("..") is not allowed');
    if (segment === '' || segment === '.') continue;
    segments.push(segment);
  }
  if (segments.length === 0) return fail('write scope resolves to an empty path');

  let normalized = segments.join('/');
  if (caseSensitive === false) normalized = normalized.toLowerCase();
  return { ok: true, normalized };
}

/**
 * 判断两个写入范围是否按完整路径段前缀重叠（`src/a` 与 `src/a/file.js` 重叠；`src/a` 与 `src/ab` 不重叠）。
 *
 * @param {string} scopeA
 * @param {string} scopeB
 * @param {{ caseSensitive?: boolean }} [options]
 * @returns {boolean}
 */
export function writeScopesOverlap(scopeA, scopeB, { caseSensitive = false } = {}) {
  const a = normalizeWriteScope(scopeA, { caseSensitive });
  const b = normalizeWriteScope(scopeB, { caseSensitive });
  if (!a.ok || !b.ok) return false;
  return a.normalized === b.normalized
    || a.normalized.startsWith(`${b.normalized}/`)
    || b.normalized.startsWith(`${a.normalized}/`);
}

function computeAncestors(slotMap) {
  const ancestors = new Map();
  for (const slotId of slotMap.keys()) {
    const visited = new Set();
    const stack = [...(slotMap.get(slotId)?.blockedBy ?? [])];
    while (stack.length > 0) {
      const dep = stack.pop();
      if (typeof dep !== 'string' || visited.has(dep) || dep === slotId) continue;
      visited.add(dep);
      const depSlot = slotMap.get(dep);
      if (depSlot && Array.isArray(depSlot.blockedBy)) {
        for (const nextDep of depSlot.blockedBy) {
          if (!visited.has(nextDep)) stack.push(nextDep);
        }
      }
    }
    ancestors.set(slotId, visited);
  }
  return ancestors;
}

/**
 * 检测可能并发执行的非条件槽位之间的写入范围冲突。
 * 受 `blockedBy` 传递排序的槽位、条件槽位（`blocked_and_authorized`）、只读槽位及未解析 `$param` 均跳过。
 *
 * @param {Array<object>} slots
 * @param {{ caseSensitive?: boolean }} [options]
 * @returns {Array<{ slotA: string, slotB: string, paths: [string, string] }>}
 */
export function detectWriteScopeConflicts(slots, { caseSensitive = false } = {}) {
  if (!Array.isArray(slots)) return [];
  const validSlots = slots.filter((slot) => isPlainObject(slot) && typeof slot.slotId === 'string' && slot.slotId !== '');
  const slotMap = new Map();
  for (const slot of validSlots) {
    if (!slotMap.has(slot.slotId)) slotMap.set(slot.slotId, slot);
  }
  const ancestors = computeAncestors(slotMap);
  const conflicts = [];

  for (let i = 0; i < validSlots.length; i += 1) {
    const slotA = validSlots[i];
    if (slotA.when === 'blocked_and_authorized') continue;
    const scopesA = Array.isArray(slotA.writeScopes) ? slotA.writeScopes : [];
    if (scopesA.length === 0) continue;

    for (let j = i + 1; j < validSlots.length; j += 1) {
      const slotB = validSlots[j];
      if (slotB.when === 'blocked_and_authorized') continue;
      if (slotA.slotId === slotB.slotId) continue;
      const scopesB = Array.isArray(slotB.writeScopes) ? slotB.writeScopes : [];
      if (scopesB.length === 0) continue;

      if (ancestors.get(slotB.slotId)?.has(slotA.slotId) || ancestors.get(slotA.slotId)?.has(slotB.slotId)) {
        continue;
      }

      for (const rawA of scopesA) {
        if (isScopeParam(rawA)) continue;
        const normA = normalizeWriteScope(rawA, { caseSensitive });
        if (!normA.ok) continue;
        for (const rawB of scopesB) {
          if (isScopeParam(rawB)) continue;
          const normB = normalizeWriteScope(rawB, { caseSensitive });
          if (!normB.ok) continue;
          if (writeScopesOverlap(normA.normalized, normB.normalized, { caseSensitive })) {
            conflicts.push({
              slotA: slotA.slotId,
              slotB: slotB.slotId,
              paths: [normA.normalized, normB.normalized],
            });
          }
        }
      }
    }
  }
  return conflicts;
}

function findCycleSlots(slots) {
  const slotMap = new Map(slots.map((slot) => [slot.slotId, slot]));
  // 0 = unvisited, 1 = visiting, 2 = visited
  const state = new Map();
  const inCycle = new Set();

  function visit(slotId, trail) {
    const current = state.get(slotId) ?? 0;
    if (current === 2) return;
    if (current === 1) {
      const start = trail.indexOf(slotId);
      if (start >= 0) {
        for (let i = start; i < trail.length; i += 1) inCycle.add(trail[i]);
      }
      return;
    }
    state.set(slotId, 1);
    trail.push(slotId);
    const slot = slotMap.get(slotId);
    for (const dep of slot?.blockedBy ?? []) {
      if (dep !== slotId && slotMap.has(dep)) visit(dep, trail);
    }
    trail.pop();
    state.set(slotId, 2);
  }

  for (const slot of slots) visit(slot.slotId, []);
  return [...inCycle];
}

/**
 * 校验并归一化单个团队卡片模板；收集全部错误并返回 `{ ok, card }` 或 `{ ok, errors }`。
 *
 * @param {unknown} card
 * @returns {{ ok: true, card: object } | { ok: false, errors: Array<{ code: string, detail: string }> }}
 */
export function validateTeamCardTemplate(card) {
  const errors = [];
  if (!isPlainObject(card)) {
    return { ok: false, errors: [{ code: 'card_invalid', detail: 'card template must be a plain object' }] };
  }

  if (typeof card.id !== 'string' || !CARD_ID_PATTERN.test(card.id)) {
    errors.push({ code: 'card_id_invalid', detail: 'card id must match ^[a-z][a-z0-9_-]{0,47}$' });
  }

  if (
    typeof card.name !== 'string'
    || card.name.trim() === ''
    || card.name.length > 64
    || CONTROL_CHAR_PATTERN.test(card.name)
  ) {
    errors.push({ code: 'card_name_invalid', detail: 'card name must be 1-64 characters without control characters' });
  }

  const description = card.description === undefined ? '' : card.description;
  if (
    typeof description !== 'string'
    || description.length > 240
    || CONTROL_CHAR_PATTERN.test(description.replace(/[\r\n]/gu, ''))
  ) {
    errors.push({ code: 'card_description_invalid', detail: 'card description must be at most 240 characters without control characters' });
  }

  if (!CARD_MODES.includes(card.mode)) {
    errors.push({ code: 'card_mode_invalid', detail: `mode must be one of: ${CARD_MODES.join(', ')}` });
  }

  const builtIn = card.builtIn === undefined ? false : card.builtIn;
  if (typeof builtIn !== 'boolean') {
    errors.push({ code: 'card_builtin_invalid', detail: 'builtIn must be a boolean' });
  }

  if (!Array.isArray(card.slots) || card.slots.length === 0) {
    errors.push({ code: 'card_slots_invalid', detail: 'slots must be a non-empty array' });
    return { ok: false, errors };
  }

  const normalizedSlots = [];
  const seenSlotIds = new Set();

  for (let index = 0; index < card.slots.length; index += 1) {
    const rawSlot = card.slots[index];
    if (!isPlainObject(rawSlot)) {
      errors.push({ code: 'slot_invalid', detail: `slot[${index}] must be a plain object` });
      continue;
    }

    const slotIdValid = typeof rawSlot.slotId === 'string' && SLOT_ID_PATTERN.test(rawSlot.slotId);
    if (!slotIdValid) {
      errors.push({ code: 'slot_id_invalid', detail: `slot[${index}].slotId must match ^[a-z][a-z0-9_-]{0,47}$` });
    } else if (seenSlotIds.has(rawSlot.slotId)) {
      errors.push({ code: 'slot_id_duplicate', detail: `duplicate slotId "${rawSlot.slotId}"` });
    } else {
      seenSlotIds.add(rawSlot.slotId);
    }

    const label = slotIdValid ? `slot "${rawSlot.slotId}"` : `slot[${index}]`;

    if (typeof rawSlot.role !== 'string' || !ROLE_ID_PATTERN.test(rawSlot.role)) {
      errors.push({ code: 'slot_role_invalid', detail: `${label}: role must match ^[a-z][a-z0-9_-]{0,31}$` });
    }

    const hasMin = rawSlot.minCount !== undefined;
    const hasMax = rawSlot.maxCount !== undefined;
    const minValid = !hasMin || (Number.isInteger(rawSlot.minCount) && rawSlot.minCount >= 1);
    const maxValid = !hasMax || (Number.isInteger(rawSlot.maxCount) && rawSlot.maxCount >= 1);
    if (!minValid) {
      errors.push({ code: 'slot_min_count_invalid', detail: `${label}: minCount must be a positive integer` });
    }
    if (!maxValid) {
      errors.push({ code: 'slot_max_count_invalid', detail: `${label}: maxCount must be a positive integer` });
    }
    if (hasMin && hasMax && minValid && maxValid && rawSlot.minCount > rawSlot.maxCount) {
      errors.push({ code: 'slot_count_range_invalid', detail: `${label}: minCount cannot exceed maxCount` });
    }

    const count = rawSlot.count === undefined ? 1 : rawSlot.count;
    if (!Number.isInteger(count) || count < 1) {
      errors.push({ code: 'slot_count_invalid', detail: `${label}: count must be a positive integer` });
    } else {
      if (hasMin && minValid && count < rawSlot.minCount) {
        errors.push({ code: 'slot_count_invalid', detail: `${label}: count (${count}) is below minCount (${rawSlot.minCount})` });
      }
      if (hasMax && maxValid && count > rawSlot.maxCount) {
        errors.push({ code: 'slot_count_invalid', detail: `${label}: count (${count}) exceeds maxCount (${rawSlot.maxCount})` });
      }
    }

    const when = rawSlot.when === undefined ? 'always' : rawSlot.when;
    if (!SLOT_WHEN_VALUES.includes(when)) {
      errors.push({ code: 'slot_when_invalid', detail: `${label}: when must be one of: ${SLOT_WHEN_VALUES.join(', ')}` });
    }

    const rawScopes = rawSlot.writeScopes === undefined ? [] : rawSlot.writeScopes;
    const writeScopes = [];
    if (!Array.isArray(rawScopes)) {
      errors.push({ code: 'slot_write_scopes_invalid', detail: `${label}: writeScopes must be an array of strings` });
    } else {
      for (const scope of rawScopes) {
        if (typeof scope !== 'string') {
          errors.push({ code: 'write_scope_invalid', detail: `${label}: writeScope entry must be a string` });
          continue;
        }
        if (isScopeParam(scope)) {
          writeScopes.push(scope);
          continue;
        }
        const normalized = normalizeWriteScope(scope, { caseSensitive: true });
        if (!normalized.ok) {
          errors.push({ code: normalized.code, detail: `${label}: ${normalized.reason}` });
          continue;
        }
        writeScopes.push(normalized.normalized);
      }
    }

    const rawBlockedBy = rawSlot.blockedBy === undefined ? [] : rawSlot.blockedBy;
    const blockedBy = [];
    if (!Array.isArray(rawBlockedBy)) {
      errors.push({ code: 'slot_blocked_by_invalid', detail: `${label}: blockedBy must be an array of slotId strings` });
    } else {
      for (const dep of rawBlockedBy) {
        if (typeof dep !== 'string' || dep === '') {
          errors.push({ code: 'slot_blocked_by_invalid', detail: `${label}: blockedBy entries must be non-empty strings` });
          continue;
        }
        if (!blockedBy.includes(dep)) blockedBy.push(dep);
      }
    }

    const normalizedSlot = {
      slotId: rawSlot.slotId,
      role: rawSlot.role,
      count,
      when,
      writeScopes,
      blockedBy,
    };
    if (hasMin && minValid) normalizedSlot.minCount = rawSlot.minCount;
    if (hasMax && maxValid) normalizedSlot.maxCount = rawSlot.maxCount;
    normalizedSlots.push(normalizedSlot);
  }

  for (const slot of normalizedSlots) {
    if (typeof slot.slotId !== 'string' || !seenSlotIds.has(slot.slotId)) continue;
    for (const dep of slot.blockedBy) {
      if (dep === slot.slotId) {
        errors.push({ code: 'slot_self_loop', detail: `slot "${slot.slotId}" cannot block on itself` });
      } else if (!seenSlotIds.has(dep)) {
        errors.push({ code: 'slot_blocked_by_missing', detail: `slot "${slot.slotId}" references unknown blockedBy slot "${dep}"` });
      }
    }
  }

  const validIdSlots = normalizedSlots.filter((slot) => typeof slot.slotId === 'string' && seenSlotIds.has(slot.slotId));
  const cycleSlots = findCycleSlots(validIdSlots);
  if (cycleSlots.length > 0) {
    errors.push({ code: 'slot_cycle', detail: `dependency cycle detected among slots: ${cycleSlots.join(', ')}` });
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    card: {
      id: card.id,
      name: card.name.trim(),
      description,
      mode: card.mode,
      builtIn,
      slots: normalizedSlots,
    },
  };
}

/**
 * 校验 `'defaults'` 哨兵或 `{ cards: [...] }`；空数组 `{ cards: [] }` 合法且不会回填默认值。
 *
 * @param {unknown} value
 * @returns {'defaults' | { cards: Array<object> }}
 */
export function validateTeamCardsConfig(value) {
  if (value === 'defaults') return value;
  if (!isPlainObject(value) || !Array.isArray(value.cards)) {
    throw new Error('teamCards must be "defaults" or { cards: [...] }.');
  }
  const seen = new Set();
  const cards = value.cards.map((rawCard, index) => {
    const validated = validateTeamCardTemplate(rawCard);
    if (!validated.ok) {
      const summary = validated.errors.map((err) => `${err.code}: ${err.detail}`).join('; ');
      throw new Error(`teamCards.cards[${index}] invalid: ${summary}`);
    }
    if (seen.has(validated.card.id)) {
      throw new Error(`cardIdDuplicate: duplicate card id "${validated.card.id}".`);
    }
    seen.add(validated.card.id);
    return validated.card;
  });
  return { cards };
}

/**
 * 解析团队卡片配置：仅 `undefined` 与 `'defaults'` 返回内置默认卡片；
 * `{ cards }` 返回校验后的数组（空保持为空）；非法值 fail-closed 返回 `null`。
 *
 * @param {unknown} value
 * @returns {Array<object> | null}
 */
export function resolveTeamCards(value) {
  if (value === undefined || value === 'defaults') return DEFAULT_TEAM_CARDS;
  try {
    return validateTeamCardsConfig(value).cards;
  } catch {
    return null;
  }
}

function readScopeBinding(bindings, param) {
  if (hasOwn(bindings, param)) return { present: true, value: bindings[param] };
  const stripped = param.slice(1);
  if (hasOwn(bindings, stripped)) return { present: true, value: bindings[stripped] };
  return { present: false, value: undefined };
}

function extractProtectionReasons(preview) {
  if (!isPlainObject(preview)) return [];
  const isProtected = preview.protected === true
    || preview.effectiveProtected === true
    || preview.error?.code === 'protected';
  if (!isProtected || preview.released === true) return [];
  if (Array.isArray(preview.reasons) && preview.reasons.length > 0) return [...preview.reasons];
  if (Array.isArray(preview.error?.reasons) && preview.error.reasons.length > 0) return [...preview.error.reasons];
  return ['protected'];
}

/**
 * 零激活团队卡片预览：纯函数聚合模式、作用域绑定/冲突、实例展开、成本估算与保护确认提示。
 *
 * @param {object} cardTemplate
 * @param {object} snapshot
 * @param {object} [options]
 * @returns {object}
 */
export function previewTeamCard(cardTemplate, snapshot, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const {
    previewSlot,
    scopeBindings = {},
    caseSensitive = false,
    slotCounts = {},
    ...slotOptions
  } = opts;
  const bindings = isPlainObject(scopeBindings) ? scopeBindings : {};
  const counts = isPlainObject(slotCounts) ? slotCounts : {};
  const snapshotRevision = isPlainObject(snapshot) && typeof snapshot.revision === 'string' && snapshot.revision !== ''
    ? snapshot.revision
    : null;

  const validated = validateTeamCardTemplate(cardTemplate);
  if (!validated.ok) {
    return {
      ok: false,
      policyOnly: true,
      activationCount: 0,
      cardId: isPlainObject(cardTemplate) && typeof cardTemplate.id === 'string' ? cardTemplate.id : null,
      cardName: isPlainObject(cardTemplate) && typeof cardTemplate.name === 'string' ? cardTemplate.name : null,
      mode: null,
      snapshotRevision,
      errors: validated.errors,
      unresolvedScopes: [],
      writeScopeConflicts: [],
      slots: [],
      conditionalSlots: [],
      protectedWarnings: [],
      requiresConfirmation: false,
      knownCostWeightSum: 0,
      unknownCount: 0,
      estimatedTotalCostWeight: 0,
    };
  }

  const card = validated.card;
  const errors = [];
  const unresolvedScopes = [];
  const resolvedCounts = new Map();
  const resolvedScopesBySlot = new Map();

  for (const slot of card.slots) {
    let count = slot.count;
    if (hasOwn(counts, slot.slotId)) {
      const override = counts[slot.slotId];
      if (!Number.isInteger(override) || override < 1) {
        errors.push({ code: 'slot_count_invalid', detail: `slot "${slot.slotId}": count override must be a positive integer` });
      } else if (slot.minCount !== undefined && override < slot.minCount) {
        errors.push({ code: 'slot_count_invalid', detail: `slot "${slot.slotId}": count (${override}) is below minCount (${slot.minCount})` });
      } else if (slot.maxCount !== undefined && override > slot.maxCount) {
        errors.push({ code: 'slot_count_invalid', detail: `slot "${slot.slotId}": count (${override}) exceeds maxCount (${slot.maxCount})` });
      } else {
        count = override;
      }
    }
    resolvedCounts.set(slot.slotId, count);

    const scopes = [];
    for (const rawScope of slot.writeScopes) {
      if (isScopeParam(rawScope)) {
        const binding = readScopeBinding(bindings, rawScope);
        if (!binding.present || typeof binding.value !== 'string' || binding.value.trim() === '') {
          unresolvedScopes.push({ slotId: slot.slotId, param: rawScope });
          scopes.push(rawScope);
          continue;
        }
        const normalized = normalizeWriteScope(binding.value, { caseSensitive });
        if (!normalized.ok) {
          errors.push({
            code: normalized.code,
            detail: `slot "${slot.slotId}" binding for "${rawScope}": ${normalized.reason}`,
          });
          scopes.push(rawScope);
          continue;
        }
        scopes.push(normalized.normalized);
      } else {
        const normalized = normalizeWriteScope(rawScope, { caseSensitive });
        if (!normalized.ok) {
          errors.push({ code: normalized.code, detail: `slot "${slot.slotId}": ${normalized.reason}` });
          continue;
        }
        scopes.push(normalized.normalized);
      }
    }
    resolvedScopesBySlot.set(slot.slotId, scopes);
  }

  let resolvedMode = card.mode;
  if (card.id === 'card-research') {
    const researchCount = resolvedCounts.get('researcher') ?? 1;
    resolvedMode = researchCount >= 2 ? 'parallel' : 'serial';
  }

  const conflictInput = card.slots.map((slot) => ({
    slotId: slot.slotId,
    when: slot.when,
    writeScopes: resolvedScopesBySlot.get(slot.slotId) ?? [],
    blockedBy: slot.blockedBy,
  }));
  const writeScopeConflicts = detectWriteScopeConflicts(conflictInput, { caseSensitive });

  const instanceIdsBySlot = new Map();
  for (const slot of card.slots) {
    const count = resolvedCounts.get(slot.slotId) ?? slot.count;
    const ids = count === 1
      ? [slot.slotId]
      : Array.from({ length: count }, (_, idx) => `${slot.slotId}-${idx + 1}`);
    instanceIdsBySlot.set(slot.slotId, ids);
  }

  const slots = [];
  const conditionalSlots = [];
  const protectedWarnings = [];
  let knownCostWeightSum = 0;
  let unknownCount = 0;

  for (const slot of card.slots) {
    const instanceIds = instanceIdsBySlot.get(slot.slotId) ?? [slot.slotId];
    const blockedByInstances = [];
    for (const depSlotId of slot.blockedBy) {
      const depIds = instanceIdsBySlot.get(depSlotId) ?? [];
      for (const depId of depIds) blockedByInstances.push(depId);
    }
    const writeScopes = resolvedScopesBySlot.get(slot.slotId) ?? [];
    const isConditional = slot.when === 'blocked_and_authorized';

    for (const instanceId of instanceIds) {
      const slotInput = {
        slotId: slot.slotId,
        instanceId,
        role: slot.role,
        when: slot.when,
        writeScopes: [...writeScopes],
        blockedBy: [...blockedByInstances],
      };

      let status = 'unpreviewed';
      let preview = null;
      let costWeight = 'unknown';

      if (typeof previewSlot === 'function') {
        try {
          preview = previewSlot(slotInput, snapshot, slotOptions);
        } catch (error) {
          preview = {
            ok: false,
            error: { code: 'slot_preview_failed', reason: error?.message ?? String(error) },
          };
        }

        const reasons = extractProtectionReasons(preview);
        if (reasons.length > 0) {
          protectedWarnings.push({ slotId: instanceId, reasons });
        }

        const rawCost = preview?.costWeight;
        costWeight = typeof rawCost === 'number' && Number.isFinite(rawCost) && rawCost >= 0
          ? rawCost
          : 'unknown';

        if (preview?.ok === false) {
          status = preview.error?.code === 'protected' ? 'protected' : 'error';
          if (preview.error?.code !== 'protected') {
            errors.push({
              code: preview.error?.code ?? 'slot_preview_failed',
              detail: `slot "${instanceId}": ${preview.error?.reason ?? preview.error?.code ?? 'preview failed'}`,
            });
          }
        } else if (reasons.length > 0) {
          status = 'protected';
        } else {
          status = 'ok';
        }
      }

      if (!isConditional) {
        if (costWeight === 'unknown') unknownCount += 1;
        else knownCostWeightSum += costWeight;
      }

      const entry = {
        ...slotInput,
        status,
        costWeight,
        preview,
      };
      if (isConditional) conditionalSlots.push(entry);
      else slots.push(entry);
    }
  }

  const requiresConfirmation = protectedWarnings.length > 0 || conditionalSlots.length > 0;
  const estimatedTotalCostWeight = unknownCount > 0 ? 'unknown' : knownCostWeightSum;

  return {
    ok: errors.length === 0 && unresolvedScopes.length === 0 && writeScopeConflicts.length === 0,
    policyOnly: true,
    activationCount: 0,
    cardId: card.id,
    cardName: card.name,
    mode: resolvedMode,
    snapshotRevision,
    errors,
    unresolvedScopes,
    writeScopeConflicts,
    slots,
    conditionalSlots,
    protectedWarnings,
    requiresConfirmation,
    knownCostWeightSum,
    unknownCount,
    estimatedTotalCostWeight,
  };
}

/**
 * 将零激活预览投影为与 `sws/packages/swarm/client/workbench.js` 同构的多行审批卡片模型
 * （供 dock / 抽屉 / CLI 直接复用，不从零造卡片结构）。
 */
export function buildWorkbenchCardView(preview, { planHash = '', expiresAt = '' } = {}) {
  const src = preview && typeof preview === 'object' ? preview : {};
  const allSlots = [
    ...(Array.isArray(src.slots) ? src.slots : []),
    ...(Array.isArray(src.conditionalSlots) ? src.conditionalSlots : []),
  ];
  const tasks = allSlots.map((slot) => {
    const p = slot.preview && typeof slot.preview === 'object' ? slot.preview : {};
    const route = p.route && typeof p.route === 'object' ? p.route : {};
    const provider = typeof route.provider === 'string' ? route.provider : '';
    const model = typeof route.model === 'string' ? route.model : '';
    const reasoningEffort = typeof p.appliedEffort === 'string' ? p.appliedEffort : '';
    const tier = typeof p.resolvedTier === 'string' ? p.resolvedTier : '';
    const scopes = Array.isArray(slot.writeScopes) ? slot.writeScopes : [];
    const blockedBy = Array.isArray(slot.blockedBy) ? slot.blockedBy : [];
    const status = typeof slot.status === 'string' ? slot.status : 'unpreviewed';
    return {
      taskId: slot.instanceId ?? slot.slotId ?? '',
      role: slot.role ?? '',
      when: slot.when ?? 'always',
      status,
      provider,
      model,
      tier,
      reasoningEffort,
      writeScopes: scopes,
      blockedBy,
      quotaStatus: typeof p.quotaStatus === 'string' ? p.quotaStatus : 'unknown',
      costWeight: slot.costWeight ?? 'unknown',
      protected: status === 'protected' || p.effectiveProtected === true,
      line: [
        slot.instanceId ?? slot.slotId ?? '-',
        slot.role ?? '-',
        provider && model ? `${provider}:${model}` : '-',
        tier || '-',
        reasoningEffort || '-',
        scopes.length > 0 ? scopes.join(',') : '只读',
        slot.when === 'blocked_and_authorized' ? '需单次授权' : status,
      ].join(' | '),
    };
  });
  // 分离 snapshotRevision 与 planHash：未显式生成计划摘要时 planHash 保持为空，绝不冒充。
  const fullHash = typeof planHash === 'string' ? planHash : '';
  const snapshotRevision = typeof src.snapshotRevision === 'string' ? src.snapshotRevision : '';
  const hasErrors = Array.isArray(src.errors) && src.errors.length > 0;
  const hasConflicts = Array.isArray(src.writeScopeConflicts) && src.writeScopeConflicts.length > 0;
  const hasUnresolved = Array.isArray(src.unresolvedScopes) && src.unresolvedScopes.length > 0;
  const hasUnknownAuth = allSlots.some((slot) => slot.preview?.hostAuthorization === 'unknown');
  const hasDeniedAuth = allSlots.some((slot) => slot.preview?.hostAuthorization === 'denied');
  let status = 'ready';
  if (src.ok === false || hasErrors || hasConflicts || hasUnresolved || hasDeniedAuth) status = 'blocked';
  else if (src.requiresConfirmation === true) status = 'pending_confirmation';
  else if (hasUnknownAuth) status = 'auth_unknown';
  return {
    id: src.cardId ?? '',
    title: src.cardName ?? src.cardId ?? '',
    mode: src.mode ?? 'serial',
    status,
    snapshotRevision,
    planHash: fullHash,
    planHashShort: fullHash ? fullHash.slice(0, 12) : '',
    expiresAtText: typeof expiresAt === 'string' ? expiresAt : '',
    tasks,
    taskLines: tasks.map((t) => t.line),
    requiresConfirmation: src.requiresConfirmation === true,
    errors: Array.isArray(src.errors) ? src.errors : [],
    writeScopeConflicts: Array.isArray(src.writeScopeConflicts) ? src.writeScopeConflicts : [],
    unresolvedScopes: Array.isArray(src.unresolvedScopes) ? src.unresolvedScopes : [],
    protectedWarnings: Array.isArray(src.protectedWarnings) ? src.protectedWarnings : [],
    costSummary: {
      knownCostWeightSum: src.knownCostWeightSum ?? 0,
      unknownCount: src.unknownCount ?? 0,
      estimatedTotalCostWeight: src.estimatedTotalCostWeight ?? 'unknown',
    },
    disclaimer: '这是零激活派发预览；受保护档与救火档仅在弹窗确认签发一次性 approvalRef 后才会启动。',
  };
}
