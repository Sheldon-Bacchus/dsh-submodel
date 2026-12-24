import test from 'node:test';
import assert from 'node:assert/strict';
import { Config, readPresets } from '../../lib/config.js';
import { apply } from '../../lib/index.js';

function makeFakeHost(presetMap) {
  const registeredByAgent = new Map();
  const sections = [];
  const agents = [...presetMap.keys()];
  const nativeDefinition = {
    name: 'subagent',
    description: 'native subagent',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string' },
        prompt: { type: 'string' },
        provider: { type: 'string' },
        model: { type: 'string' },
        reasoning_effort: { type: 'string' },
      },
      required: ['description', 'prompt'],
    },
    output: { type: 'string' },
  };
  const makeTools = (agent) => ({
    get: (name) => (name === 'subagent' ? nativeDefinition : name === 'list_subagent_models' ? {} : undefined),
    guard: () => () => {},
    register: (def) => {
      if (!registeredByAgent.has(agent.id)) registeredByAgent.set(agent.id, []);
      registeredByAgent.get(agent.id).push(def.name);
      return () => {};
    },
  });
  for (const a of agents) {
    a.ctx = {
      tools: makeTools(a),
      on: () => () => {},
    };
  }
  const presetService = {
    composedPreset: (agentCtx) => {
      const hit = agents.find((a) => a.ctx === agentCtx);
      return hit ? presetMap.get(hit) : undefined;
    },
  };
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    tools: makeTools({ id: 'global' }),
    systemPrompt: {
      getSectionOrder: (name) => (name === 'TEAM_POLICY' ? 600 : undefined),
      section: (s) => sections.push(s),
    },
    get: (key) => {
      if (key === 'agentPresets') return presetService;
      if (key === 'agents') return { list: () => agents };
      return undefined;
    },
    on: () => () => {},
    effect: () => {},
  };
  return { ctx, registeredByAgent, sections };
}

test('readPresets keeps single-preset compatibility and deduplicates multi-preset arrays', () => {
  assert.deepEqual(readPresets({}), ['standard']);
  assert.deepEqual(readPresets({ preset: 'sws' }), ['sws']);
  assert.deepEqual(readPresets({ preset: 'sws', presets: [] }), ['sws']);
  assert.deepEqual(readPresets({ preset: 'standard', presets: ['standard', ' sws ', 'sws-ptc', 'sws'] }), [
    'standard',
    'sws',
    'sws-ptc',
  ]);
});

test('Config validates presets array and preserves legacy preset default', () => {
  const def = Config({});
  assert.equal(def.preset, 'standard');
  assert.deepEqual(def.presets, []);

  const parsed = Config({ presets: ['standard', 'sws', 'sws-ptc'] });
  assert.deepEqual(parsed.presets, ['standard', 'sws', 'sws-ptc']);
  assert.throws(() => Config({ presets: ['   '] }));
});

test('apply installs delegate_task on all configured presets and skips unlisted presets', async () => {
  const makeAgent = (id) => ({ id, session: { id, header: { id } }, options: {} });
  const aStd = makeAgent('agent-std');
  const aSws = makeAgent('agent-sws');
  const aPtc = makeAgent('agent-ptc');
  const aOther = makeAgent('agent-other');

  const { ctx, registeredByAgent } = makeFakeHost(new Map([
    [aStd, 'standard'],
    [aSws, 'sws'],
    [aPtc, 'sws-ptc'],
    [aOther, 'learning'],
  ]));

  apply(ctx, {
    enabled: true,
    presets: ['standard', 'sws', 'sws-ptc'],
    modelGroups: {
      executors: [{ provider: 'opencode-go', model: 'deepseek-v4.1-flash', note: '', reasoningEffort: 'high' }],
      experts: [],
    },
    watchdog: { mode: 'off', tiers: ['executor'], warnTokens: 10000000, graceMs: 60000, maxRetries: 1 },
    teamFit: { enabled: true },
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(registeredByAgent.get('agent-std'), ['delegate_task']);
  assert.deepEqual(registeredByAgent.get('agent-sws'), ['delegate_task']);
  assert.deepEqual(registeredByAgent.get('agent-ptc'), ['delegate_task']);
  assert.equal(registeredByAgent.has('agent-other'), false);
});
