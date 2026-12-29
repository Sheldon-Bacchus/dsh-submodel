/**
 * In-memory batch capacity reservation ledger.
 *
 * Pure zero-dependency module: enforces synchronous integer concurrency
 * reservations per provider/accountGeneration/window key with strict
 * reserved -> started | released | indeterminate lifecycle rules.
 */

function normalizeCap(value) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return undefined;
  }
  return value;
}

function isValidCostUnit(costUnit) {
  return typeof costUnit === 'number' && Number.isSafeInteger(costUnit) && costUnit > 0;
}

function snapshotCaps(capacityByKey) {
  const caps = new Map();
  if (capacityByKey instanceof Map) {
    for (const [key, value] of capacityByKey.entries()) {
      if (typeof key !== 'string' || key.length === 0) continue;
      const cap = normalizeCap(value);
      if (cap !== undefined) caps.set(key, cap);
    }
    return caps;
  }
  if (capacityByKey && typeof capacityByKey === 'object' && !Array.isArray(capacityByKey)) {
    for (const key of Object.keys(capacityByKey)) {
      if (key.length === 0) continue;
      const cap = normalizeCap(capacityByKey[key]);
      if (cap !== undefined) caps.set(key, cap);
    }
  }
  return caps;
}

/**
 * Builds the canonical isolation key for capacity accounting.
 */
export function capacityKey(provider, accountGeneration, windowId = 'default') {
  return `${provider}\0${accountGeneration}\0${windowId}`;
}

/**
 * Creates an isolated in-memory batch capacity ledger instance.
 */
export function createBatchCapacityLedger({ capacityByKey = {} } = {}) {
  const caps = snapshotCaps(capacityByKey);
  const inUseByKey = new Map();
  const reservations = new Map();
  let nextReservationSeq = 1;

  function status(key) {
    const cap = typeof key === 'string' && key.length > 0 ? caps.get(key) : undefined;
    const inUse = typeof key === 'string' && key.length > 0 ? (inUseByKey.get(key) ?? 0) : 0;
    if (cap === undefined) {
      return {
        capacityStatus: 'unknown',
        cap: undefined,
        inUse,
        remaining: undefined,
      };
    }
    const remaining = Math.max(0, cap - inUse);
    return {
      capacityStatus: remaining > 0 ? 'available' : 'exhausted',
      cap,
      inUse,
      remaining,
    };
  }

  function canReserve(key, costUnit = 1) {
    if (typeof key !== 'string' || key.length === 0) {
      return {
        ok: false,
        capacityStatus: 'unknown',
        reason: 'invalid_key',
      };
    }
    const current = status(key);
    if (!isValidCostUnit(costUnit)) {
      return {
        ok: false,
        capacityStatus: current.capacityStatus,
        ...(current.remaining !== undefined ? { remaining: current.remaining } : {}),
        reason: 'invalid_cost_unit',
      };
    }
    if (current.capacityStatus === 'unknown') {
      return {
        ok: true,
        capacityStatus: 'unknown',
        reason: 'capacity_unknown',
      };
    }
    if (costUnit > current.remaining) {
      return {
        ok: false,
        capacityStatus: current.capacityStatus,
        remaining: current.remaining,
        reason: 'capacity_exhausted',
      };
    }
    return {
      ok: true,
      capacityStatus: current.capacityStatus,
      remaining: current.remaining,
    };
  }

  function reserve(key, costUnit = 1) {
    const check = canReserve(key, costUnit);
    if (!check.ok) return check;

    const reservationId = `res-${nextReservationSeq++}`;
    const nextInUse = (inUseByKey.get(key) ?? 0) + costUnit;
    inUseByKey.set(key, nextInUse);
    reservations.set(reservationId, {
      id: reservationId,
      key,
      costUnit,
      state: 'reserved',
    });

    if (check.capacityStatus === 'unknown') {
      return {
        ok: true,
        reservationId,
        capacityStatus: 'unknown',
        reason: 'capacity_unknown',
      };
    }

    const cap = caps.get(key);
    const remaining = Math.max(0, cap - nextInUse);
    return {
      ok: true,
      reservationId,
      capacityStatus: remaining > 0 ? 'available' : 'exhausted',
      remaining,
    };
  }

  function markStarted(reservationId) {
    const record = reservations.get(reservationId);
    if (!record || record.state !== 'reserved') return false;
    record.state = 'started';
    return true;
  }

  function markIndeterminate(reservationId) {
    const record = reservations.get(reservationId);
    if (!record || record.state !== 'reserved') return false;
    record.state = 'indeterminate';
    return true;
  }

  function release(reservationId) {
    const record = reservations.get(reservationId);
    if (!record || record.state !== 'reserved') return false;
    record.state = 'released';
    const nextInUse = Math.max(0, (inUseByKey.get(record.key) ?? 0) - record.costUnit);
    inUseByKey.set(record.key, nextInUse);
    return true;
  }

  function releaseBatch(reservationIds) {
    if (!reservationIds || typeof reservationIds[Symbol.iterator] !== 'function') {
      return 0;
    }
    let releasedCount = 0;
    for (const reservationId of reservationIds) {
      if (release(reservationId)) releasedCount += 1;
    }
    return releasedCount;
  }

  return {
    canReserve,
    reserve,
    markStarted,
    markIndeterminate,
    release,
    releaseBatch,
    status,
  };
}
