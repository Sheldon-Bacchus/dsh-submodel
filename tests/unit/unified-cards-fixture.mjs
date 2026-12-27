/**
 * unified-cards-fixture.mjs —— Standalone offline test suite for lib/cards.js.
 *
 * Uses only node:assert/strict and ../../lib/cards.js.
 * Run: node tests/unit/unified-cards-fixture.mjs
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_TEAM_CARDS,
  normalizeWriteScope,
  writeScopesOverlap,
  detectWriteScopeConflicts,
  validateTeamCardTemplate,
  validateTeamCardsConfig,
  resolveTeamCards,
  previewTeamCard,
} from '../../lib/cards.js';

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    failed += 1;
    failures.push({ name, error: error?.stack ?? String(error) });
  }
}

const byId = (id) => DEFAULT_TEAM_CARDS.find((card) => card.id === id);

// 1. DEFAULT_TEAM_CARDS shape & immutability
test('DEFAULT_TEAM_CARDS contains the 4 built-in cards in frozen state', () => {
  assert.ok(Object.isFrozen(DEFAULT_TEAM_CARDS));
  assert.deepEqual(
    DEFAULT_TEAM_CARDS.map((card) => card.id),
    ['card-research', 'card-single-impl', 'card-parallel-dev', 'card-high-risk-review'],
  );
  for (const card of DEFAULT_TEAM_CARDS) {
    assert.ok(Object.isFrozen(card));
    assert.ok(Object.isFrozen(card.slots));
    for (const slot of card.slots) {
      assert.ok(Object.isFrozen(slot));
      assert.ok(Object.isFrozen(slot.writeScopes));
      assert.ok(Object.isFrozen(slot.blockedBy));
    }
    const validated = validateTeamCardTemplate(card);
    assert.equal(validated.ok, true, `${card.id} should validate cleanly`);
  }
});

test('DEFAULT_TEAM_CARDS exact slot contracts match spec', () => {
  const research = byId('card-research');
  assert.equal(research.mode, 'serial');
  assert.equal(research.slots.length, 1);
  assert.deepEqual(research.slots[0], {
    slotId: 'researcher', role: 'researcher', count: 1, minCount: 1, maxCount: 3,
    when: 'always', writeScopes: [], blockedBy: [],
  });

  const single = byId('card-single-impl');
  assert.equal(single.mode, 'serial');
  assert.deepEqual(single.slots.map((s) => ({
    slotId: s.slotId, role: s.role, count: s.count, when: s.when, writeScopes: s.writeScopes, blockedBy: s.blockedBy,
  })), [
    { slotId: 'implementer', role: 'implementer', count: 1, when: 'always', writeScopes: ['$module'], blockedBy: [] },
    { slotId: 'verifier', role: 'verifier', count: 1, when: 'always', writeScopes: [], blockedBy: ['implementer'] },
  ]);

  const parallel = byId('card-parallel-dev');
  assert.equal(parallel.mode, 'partial_parallel');
  assert.deepEqual(parallel.slots.map((s) => s.slotId), ['frontend', 'backend', 'integrator', 'reviewer']);
  assert.deepEqual(parallel.slots[0].writeScopes, ['$frontend']);
  assert.deepEqual(parallel.slots[1].writeScopes, ['$backend']);
  assert.deepEqual(parallel.slots[2].writeScopes, ['$integration']);
  assert.deepEqual(parallel.slots[2].blockedBy, ['frontend', 'backend']);
  assert.deepEqual(parallel.slots[3].blockedBy, ['integrator']);
  assert.deepEqual(parallel.slots[3].writeScopes, []);

  const highRisk = byId('card-high-risk-review');
  assert.equal(highRisk.mode, 'serial');
  assert.deepEqual(highRisk.slots.map((s) => ({ slotId: s.slotId, when: s.when, blockedBy: s.blockedBy })), [
    { slotId: 'planner', when: 'always', blockedBy: [] },
    { slotId: 'reviewer', when: 'always', blockedBy: ['planner'] },
    { slotId: 'rescue', when: 'blocked_and_authorized', blockedBy: ['reviewer'] },
  ]);
});

// 2. normalizeWriteScope
test('normalizeWriteScope normalizes valid relative paths', () => {
  assert.deepEqual(normalizeWriteScope('src\\API\\\\Users/'), { ok: true, normalized: 'src/api/users' });
  assert.deepEqual(normalizeWriteScope('src\\API\\\\Users/', { caseSensitive: true }), { ok: true, normalized: 'src/API/Users' });
  assert.deepEqual(normalizeWriteScope('./src/./a///b/.'), { ok: true, normalized: 'src/a/b' });
  assert.deepEqual(normalizeWriteScope('lib/cards.js'), { ok: true, normalized: 'lib/cards.js' });
  assert.deepEqual(normalizeWriteScope('src/a..b/file.js'), { ok: true, normalized: 'src/a..b/file.js' });
  assert.deepEqual(normalizeWriteScope('src/$special/index.js'), { ok: true, normalized: 'src/$special/index.js' });
});

test('normalizeWriteScope rejects unsafe paths and placeholders', () => {
  const rejected = [
    '',
    '   ',
    '.',
    './',
    './.',
    '/foo',
    '/etc/passwd',
    '\\foo',
    '\\\\server\\share',
    '\\\\server\\share\\dir',
    '//server/share',
    'C:\\repo\\src',
    'C:/repo/src',
    'd:relative',
    '../src',
    'src/..',
    'src/../lib',
    'src/a\x00b',
    'src/a\nb',
    'src/a\tb',
    'src/*.js',
    'src/file?.js',
    'src/[ab].js',
    'src/{a,b}.js',
    '$module',
    '$front_end-1',
    null,
    123,
  ];
  for (const input of rejected) {
    const res = normalizeWriteScope(input);
    assert.equal(res.ok, false, `expected reject for ${JSON.stringify(input)}`);
    assert.equal(res.code, 'write_scope_invalid');
    assert.ok(typeof res.reason === 'string' && res.reason.length > 0);
  }
});

// 3. writeScopesOverlap
test('writeScopesOverlap enforces full path-segment prefix semantics', () => {
  assert.equal(writeScopesOverlap('src/a', 'src/a'), true);
  assert.equal(writeScopesOverlap('src/a', 'src/a/file.js'), true);
  assert.equal(writeScopesOverlap('src/a/file.js', 'src/a'), true);
  assert.equal(writeScopesOverlap('src\\a', './src/a/sub/'), true);
  assert.equal(writeScopesOverlap('src/a', 'src/ab'), false);
  assert.equal(writeScopesOverlap('src/a', 'src/a-b'), false);
  assert.equal(writeScopesOverlap('SRC/a', 'src/a/b'), true);
  assert.equal(writeScopesOverlap('SRC/a', 'src/a/b', { caseSensitive: true }), false);
  assert.equal(writeScopesOverlap('$module', '$module'), false);
  assert.equal(writeScopesOverlap('../a', '../a'), false);
});

// 4. detectWriteScopeConflicts
test('detectWriteScopeConflicts finds parallel overlaps and skips ordered/conditional/readonly/unresolved', () => {
  const parallelConflict = detectWriteScopeConflicts([
    { slotId: 'a', when: 'always', writeScopes: ['src/app'], blockedBy: [] },
    { slotId: 'b', when: 'always', writeScopes: ['src/app/api'], blockedBy: [] },
    { slotId: 'c', when: 'always', writeScopes: ['src/app/ui'], blockedBy: ['a'] }, // directly ordered after a
    { slotId: 'd', when: 'always', writeScopes: ['src/app'], blockedBy: ['c'] }, // transitively ordered after a
    { slotId: 'e', when: 'blocked_and_authorized', writeScopes: ['src/app'], blockedBy: [] }, // conditional
    { slotId: 'f', when: 'always', writeScopes: [], blockedBy: [] }, // read-only
    { slotId: 'g', when: 'always', writeScopes: ['$unresolved'], blockedBy: [] }, // unresolved placeholder
  ]);

  const pairs = parallelConflict.map((c) => `${c.slotA}:${c.slotB}:${c.paths.join('|')}`);
  assert.ok(pairs.includes('a:b:src/app|src/app/api'));
  assert.ok(pairs.includes('b:c:src/app/api|src/app/ui') === false);
  assert.ok(pairs.includes('b:d:src/app/api|src/app'));
  assert.equal(pairs.some((p) => p.includes('a:c')), false, 'direct blockedBy must not conflict');
  assert.equal(pairs.some((p) => p.includes('a:d')), false, 'transitive blockedBy must not conflict');
  assert.equal(pairs.some((p) => p.includes('e')), false, 'conditional slot must not conflict');
  assert.equal(pairs.some((p) => p.includes('f')), false, 'read-only slot must not conflict');
  assert.equal(pairs.some((p) => p.includes('g')), false, 'unresolved $param must not conflict');
});

test('detectWriteScopeConflicts respects caseSensitive option', () => {
  const slots = [
    { slotId: 'a', when: 'always', writeScopes: ['Src/App'], blockedBy: [] },
    { slotId: 'b', when: 'always', writeScopes: ['src/app/file.js'], blockedBy: [] },
  ];
  assert.equal(detectWriteScopeConflicts(slots, { caseSensitive: false }).length, 1);
  assert.equal(detectWriteScopeConflicts(slots, { caseSensitive: true }).length, 0);
});

test('detectWriteScopeConflicts terminates safely on cyclic input', () => {
  const conflicts = detectWriteScopeConflicts([
    { slotId: 'a', when: 'always', writeScopes: ['src/x'], blockedBy: ['b'] },
    { slotId: 'b', when: 'always', writeScopes: ['src/x'], blockedBy: ['a'] },
  ]);
  assert.deepEqual(conflicts, []);
});

// 5. validateTeamCardTemplate
test('validateTeamCardTemplate accepts valid custom card and preserves scope casing', () => {
  const res = validateTeamCardTemplate({
    id: 'custom_card-1',
    name: 'Custom Flow',
    mode: 'partial_parallel',
    slots: [
      { slotId: 'worker_a', role: 'implementer', count: 2, minCount: 1, maxCount: 3, when: 'always', writeScopes: ['src/ModA', '$extra'], blockedBy: [] },
      { slotId: 'verifier', role: 'verifier', count: 1, when: 'always', writeScopes: [], blockedBy: ['worker_a'] },
    ],
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.card.slots[0].writeScopes, ['src/ModA', '$extra']);
  assert.equal(res.card.builtIn, false);
});

test('validateTeamCardTemplate rejects invalid cards with structured errors', () => {
  assert.equal(validateTeamCardTemplate(null).ok, false);
  assert.equal(validateTeamCardTemplate([]).ok, false);

  const badId = validateTeamCardTemplate({
    id: 'Bad-ID', name: 'x', mode: 'serial', slots: [{ slotId: 'a', role: 'planner', count: 1 }],
  });
  assert.equal(badId.ok, false);
  assert.ok(badId.errors.some((e) => e.code === 'card_id_invalid'));

  const badMode = validateTeamCardTemplate({
    id: 'ok', name: 'x', mode: 'fanout', slots: [{ slotId: 'a', role: 'planner', count: 1 }],
  });
  assert.equal(badMode.ok, false);
  assert.ok(badMode.errors.some((e) => e.code === 'card_mode_invalid'));

  const dupSlot = validateTeamCardTemplate({
    id: 'dup', name: 'x', mode: 'serial',
    slots: [
      { slotId: 'a', role: 'planner', count: 1 },
      { slotId: 'a', role: 'reviewer', count: 1 },
    ],
  });
  assert.equal(dupSlot.ok, false);
  assert.ok(dupSlot.errors.some((e) => e.code === 'slot_id_duplicate'));

  const badRange = validateTeamCardTemplate({
    id: 'range', name: 'x', mode: 'serial',
    slots: [{ slotId: 'a', role: 'planner', count: 4, minCount: 1, maxCount: 3 }],
  });
  assert.equal(badRange.ok, false);
  assert.ok(badRange.errors.some((e) => e.code === 'slot_count_invalid'));

  const badScope = validateTeamCardTemplate({
    id: 'scope', name: 'x', mode: 'serial',
    slots: [{ slotId: 'a', role: 'implementer', count: 1, writeScopes: ['../escape'] }],
  });
  assert.equal(badScope.ok, false);
  assert.ok(badScope.errors.some((e) => e.code === 'write_scope_invalid'));

  const missingRef = validateTeamCardTemplate({
    id: 'ref', name: 'x', mode: 'serial',
    slots: [{ slotId: 'a', role: 'planner', count: 1, blockedBy: ['ghost'] }],
  });
  assert.equal(missingRef.ok, false);
  assert.ok(missingRef.errors.some((e) => e.code === 'slot_blocked_by_missing'));

  const selfLoop = validateTeamCardTemplate({
    id: 'self', name: 'x', mode: 'serial',
    slots: [{ slotId: 'a', role: 'planner', count: 1, blockedBy: ['a'] }],
  });
  assert.equal(selfLoop.ok, false);
  assert.ok(selfLoop.errors.some((e) => e.code === 'slot_self_loop'));

  const cycle = validateTeamCardTemplate({
    id: 'cyc', name: 'x', mode: 'serial',
    slots: [
      { slotId: 'a', role: 'planner', count: 1, blockedBy: ['c'] },
      { slotId: 'b', role: 'implementer', count: 1, blockedBy: ['a'] },
      { slotId: 'c', role: 'reviewer', count: 1, blockedBy: ['b'] },
    ],
  });
  assert.equal(cycle.ok, false);
  assert.ok(cycle.errors.some((e) => e.code === 'slot_cycle'));
});

// 6. validateTeamCardsConfig & resolveTeamCards
test('validateTeamCardsConfig and resolveTeamCards handle defaults, empty, custom, and invalid configs', () => {
  assert.equal(validateTeamCardsConfig('defaults'), 'defaults');
  assert.deepEqual(validateTeamCardsConfig({ cards: [] }), { cards: [] });

  assert.equal(resolveTeamCards(undefined), DEFAULT_TEAM_CARDS);
  assert.equal(resolveTeamCards('defaults'), DEFAULT_TEAM_CARDS);
  assert.deepEqual(resolveTeamCards({ cards: [] }), []); // MUST NOT resurrect defaults

  const customCard = {
    id: 'custom-one',
    name: 'Custom One',
    mode: 'serial',
    slots: [{ slotId: 'only', role: 'researcher', count: 1 }],
  };
  const resolved = resolveTeamCards({ cards: [customCard] });
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].id, 'custom-one');

  // Rejections
  for (const invalid of [null, [], {}, { cards: 'bad' }, 'other', 42]) {
    assert.throws(() => validateTeamCardsConfig(invalid));
    assert.equal(resolveTeamCards(invalid), null);
  }
  assert.throws(() => validateTeamCardsConfig(undefined));
  assert.throws(() => validateTeamCardsConfig({ cards: [customCard, customCard] }));
  assert.equal(resolveTeamCards({ cards: [customCard, customCard] }), null);
  assert.throws(() => validateTeamCardsConfig({ cards: [{ id: 'BAD' }] }));
  assert.equal(resolveTeamCards({ cards: [{ id: 'BAD' }] }), null);
});

// 7. previewTeamCard
test('previewTeamCard switches card-research mode by slotCounts and expands instances', () => {
  const snapshot = { revision: 'sha256:abc123' };
  const p1 = previewTeamCard(byId('card-research'), snapshot, {
    slotCounts: { researcher: 1 },
  });
  assert.equal(p1.policyOnly, true);
  assert.equal(p1.activationCount, 0);
  assert.equal(p1.mode, 'serial');
  assert.equal(p1.snapshotRevision, 'sha256:abc123');
  assert.equal(p1.slots.length, 1);
  assert.equal(p1.slots[0].status, 'unpreviewed');
  assert.equal(p1.unknownCount, 1);
  assert.equal(p1.estimatedTotalCostWeight, 'unknown');

  const p3 = previewTeamCard(byId('card-research'), snapshot, {
    slotCounts: { researcher: 3 },
    previewSlot: () => ({ ok: true, costWeight: 2 }),
  });
  assert.equal(p3.ok, true);
  assert.equal(p3.policyOnly, true);
  assert.equal(p3.activationCount, 0);
  assert.equal(p3.mode, 'parallel');
  assert.equal(p3.slots.length, 3);
  assert.deepEqual(p3.slots.map((s) => s.instanceId), ['researcher-1', 'researcher-2', 'researcher-3']);
  assert.equal(p3.knownCostWeightSum, 6);
  assert.equal(p3.unknownCount, 0);
  assert.equal(p3.estimatedTotalCostWeight, 6);

  const pOutOfRange = previewTeamCard(byId('card-research'), snapshot, {
    slotCounts: { researcher: 4 },
  });
  assert.equal(pOutOfRange.ok, false);
  assert.ok(pOutOfRange.errors.some((e) => e.code === 'slot_count_invalid'));
});

test('previewTeamCard expands blockedBy to all predecessor instances', () => {
  const card = {
    id: 'fan-in',
    name: 'Fan In',
    mode: 'partial_parallel',
    slots: [
      { slotId: 'worker', role: 'implementer', count: 2, when: 'always', writeScopes: [], blockedBy: [] },
      { slotId: 'merger', role: 'integrator', count: 1, when: 'always', writeScopes: [], blockedBy: ['worker'] },
    ],
  };
  const seenInputs = [];
  const res = previewTeamCard(card, { revision: 'rev-1' }, {
    previewSlot: (input) => {
      seenInputs.push(input);
      return { ok: true, costWeight: 1 };
    },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.slots.find((s) => s.instanceId === 'merger').blockedBy, ['worker-1', 'worker-2']);
  assert.equal(seenInputs.length, 3);
});

test('previewTeamCard collects unresolvedScopes, validates bound values, and detects conflicts', () => {
  const snapshot = { revision: 'rev-2' };
  const unresolved = previewTeamCard(byId('card-single-impl'), snapshot, {
    scopeBindings: { $module: '   ' },
  });
  assert.equal(unresolved.ok, false);
  assert.deepEqual(unresolved.unresolvedScopes, [{ slotId: 'implementer', param: '$module' }]);

  const badBinding = previewTeamCard(byId('card-single-impl'), snapshot, {
    scopeBindings: { $module: '../outside' },
  });
  assert.equal(badBinding.ok, false);
  assert.ok(badBinding.errors.some((e) => e.code === 'write_scope_invalid'));

  const conflict = previewTeamCard(byId('card-parallel-dev'), snapshot, {
    scopeBindings: {
      $frontend: 'src/app',
      $backend: 'src/app/api',
      $integration: 'src/integration',
    },
    previewSlot: () => ({ ok: true, costWeight: 1 }),
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.writeScopeConflicts.length, 1);
  assert.deepEqual(conflict.writeScopeConflicts[0], {
    slotA: 'frontend',
    slotB: 'backend',
    paths: ['src/app', 'src/app/api'],
  });

  const clean = previewTeamCard(byId('card-parallel-dev'), snapshot, {
    scopeBindings: {
      frontend: 'src/web',
      backend: 'src/api',
      integration: 'src/web/bridge',
    },
    previewSlot: () => ({ ok: true, costWeight: 1 }),
  });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.writeScopeConflicts, []);
  assert.deepEqual(clean.unresolvedScopes, []);
});

test('previewTeamCard separates conditionalSlots from cost aggregation and tracks protectedWarnings', () => {
  const res = previewTeamCard(byId('card-high-risk-review'), { revision: 'rev-hr' }, {
    extraFlag: 'pass-through',
    previewSlot: (input, snap, extra) => {
      assert.equal(snap.revision, 'rev-hr');
      assert.equal(extra.extraFlag, 'pass-through');
      if (input.slotId === 'planner') return { ok: true, costWeight: 3 };
      if (input.slotId === 'reviewer') return { ok: true, costWeight: 2 };
      // Conditional rescue slot is protected and has unknown costWeight; must NOT affect cost totals.
      return { ok: false, protected: true, reasons: ['rescue_role', 'effort_max'], error: { code: 'protected', reasons: ['rescue_role', 'effort_max'] } };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.policyOnly, true);
  assert.equal(res.activationCount, 0);
  assert.equal(res.slots.length, 2);
  assert.equal(res.conditionalSlots.length, 1);
  assert.equal(res.conditionalSlots[0].slotId, 'rescue');
  assert.equal(res.knownCostWeightSum, 5);
  assert.equal(res.unknownCount, 0);
  assert.equal(res.estimatedTotalCostWeight, 5);
  assert.deepEqual(res.protectedWarnings, [{ slotId: 'rescue', reasons: ['rescue_role', 'effort_max'] }]);
  assert.equal(res.requiresConfirmation, true);
});

test('previewTeamCard aggregates unknown costWeight for regular slots', () => {
  const res = previewTeamCard(byId('card-single-impl'), { revision: 'rev-cost' }, {
    scopeBindings: { $module: 'src/core' },
    previewSlot: (input) => (
      input.slotId === 'implementer'
        ? { ok: true, costWeight: 4 }
        : { ok: true, costWeight: 'unknown' }
    ),
  });
  assert.equal(res.ok, true);
  assert.equal(res.knownCostWeightSum, 4);
  assert.equal(res.unknownCount, 1);
  assert.equal(res.estimatedTotalCostWeight, 'unknown');
  assert.equal(res.requiresConfirmation, false);
});

test('previewTeamCard handles invalid cardTemplate gracefully without throwing', () => {
  const res = previewTeamCard({ id: 'BAD' }, { revision: 'rev-x' });
  assert.equal(res.ok, false);
  assert.equal(res.policyOnly, true);
  assert.equal(res.activationCount, 0);
  assert.equal(res.snapshotRevision, 'rev-x');
  assert.ok(res.errors.length > 0);
});

const summary = { total: passed + failed, passed, failed, failures };
console.log(JSON.stringify(summary, null, 2));
if (failed > 0) process.exit(1);
