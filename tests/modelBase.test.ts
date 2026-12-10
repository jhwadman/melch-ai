/**
 * tests/modelBase.test.ts — moving an agent file onto another base
 * (lib/modelBase.ts): every shipped template and example on every base still
 * validates, leaves no Gemini model except the ones it names as kept, and
 * changes no byte outside the lines it reports; instructions
 * (prompt_writer's example files included) never move. Offline.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { validateSyndicateConfig } from '../lib/syndicateSchema.ts';
import { basesOf, needsGemini, rebase, type RebaseResult } from '../lib/modelBase.ts';
import { BASES, modelFor, providerOfModel, type Base } from '../lib/modelTiers.ts';

const pack = join(import.meta.dirname, '..', 'config', 'agents');
const files = ['templates', 'examples']
  .flatMap((dir) => readdirSync(join(pack, dir)).filter((f) => f.endsWith('.yaml')).map((f) => `${dir}/${f}`))
  .map((rel) => ({ rel, text: readFileSync(join(pack, rel), 'utf-8') }));
const LOCAL = 'qwen3:8b';

/** Throws with the engine's problems when the text is not a valid agent file (a fresh parse each time: the validator writes to it). */
const validate = (text: string, rel: string) => validateSyndicateConfig(parseYaml(text), rel);

const agents = (doc: any): Array<{ path: string; agent: any }> => [
  { path: 'orchestrator', agent: doc.orchestrator },
  ...(doc.subagents ?? []).map((agent: any, i: number) => ({ path: `subagents[${i}]`, agent })),
];

/** Every source line not reported is in the result as it was, in order. */
function assertUntouched(src: string, r: RebaseResult, label: string) {
  const gone = new Set<number>();
  for (const { from, to } of r.removed) for (let l = from; l <= to; l++) gone.add(l);
  const touched = new Set([...r.changed.map((c) => c.line), ...r.tools.map((t) => t.line)]);
  const before = src.split('\n').map((text, i) => ({ line: i + 1, text })).filter((l) => !gone.has(l.line));
  const after = r.text.split('\n');
  assert.equal(after.length, before.length, `${label}: line count`);
  before.forEach((l, i) => {
    if (!touched.has(l.line)) assert.equal(after[i], l.text, `${label}: line ${l.line} changed but is not reported`);
  });
}

test('every shipped file validates as shipped', () => {
  assert.ok(files.length >= 21, `found ${files.length} files`);
  for (const { rel, text } of files) validate(text, rel);
});

for (const base of BASES) {
  test(`every shipped file rebased onto ${base} validates, keeps its prose, and leaves Gemini only where it says`, () => {
    for (const { rel, text } of files) {
      const label = `${rel} → ${base}`;
      const r = rebase(text, base, { local: LOCAL });
      assert.doesNotThrow(() => validate(r.text, rel), label);
      assertUntouched(text, r, label);
      const src = parseYaml(text);
      const out = parseYaml(r.text);
      const kept = new Set(r.kept.map((k) => k.path));
      for (const [i, { path, agent }] of agents(out).entries()) {
        const before = agents(src)[i].agent;
        assert.equal(agent.instruction, before.instruction, `${label}: ${path}.instruction`);
        assert.equal(agent.description, before.description, `${label}: ${path}.description`);
        if (base === 'gemini' || typeof agent.model !== 'string') continue;
        if (providerOfModel(agent.model) === 'gemini') assert.ok(kept.has(`${path}.model`), `${label}: ${path} is still on ${agent.model} and not listed as kept`);
      }
      for (const c of r.changed) assert.equal(providerOfModel(c.to), base, `${label}: ${c.path} moved to ${c.to}`);
      for (const k of r.kept) assert.notEqual(providerOfModel(k.model), 'gemini', `${label}: ${k.path} kept on ${k.model}: ${k.why}`);
    }
  });
}

test("prompt_writer's instruction text, its example files' model lines included, is unchanged on every base", () => {
  const { text } = files.find((f) => f.rel === 'templates/prompt_writer.yaml')!;
  const src = parseYaml(text);
  for (const base of BASES) {
    const r = rebase(text, base, { local: LOCAL });
    const out = parseYaml(r.text);
    assert.equal(out.orchestrator.instruction, src.orchestrator.instruction);
    for (const [i, s] of src.subagents.entries()) assert.equal(out.subagents[i].instruction, s.instruction);
    if (base !== 'gemini') {
      assert.ok(r.changed.length > 0, `${base}: prompt_writer moved nothing`);
      assert.ok(r.text.includes('model: gemini-4-neon'), 'the example files inside the instruction still say gemini-4-neon');
    }
  }
});

test('a file rebased onto the base it is already on comes back byte for byte', () => {
  for (const { rel, text } of files) {
    for (const b of basesOf(text)) {
      if (b === 'typesafe' || b === 'ollama') continue;
      if (basesOf(text).size !== 1) continue;
      const r = rebase(text, b as Base, { local: LOCAL });
      assert.equal(r.text, text, `${rel} onto ${b}`);
      assert.deepEqual([r.changed, r.tools, r.removed], [[], [], []], rel);
    }
    assert.equal(rebase(text, 'gemini').text, text, `${rel} onto gemini`);
  }
});

test('model_zoo, claude and classifier keep their non-Gemini models on every base', () => {
  for (const name of ['model_zoo', 'claude', 'classifier']) {
    const { text } = files.find((f) => f.rel === `examples/${name}.yaml`)!;
    const src = agents(parseYaml(text));
    for (const base of BASES) {
      const out = agents(parseYaml(rebase(text, base, { local: LOCAL }).text));
      src.forEach(({ path, agent }, i) => {
        if (typeof agent.model === 'string' && providerOfModel(agent.model) !== 'gemini') assert.equal(out[i].agent.model, agent.model, `${name} ${path} on ${base}`);
      });
    }
  }
});

test('the light and standard pack ids map to the base\'s light and standard ids, in the source quoting', () => {
  const { text } = files.find((f) => f.rel === 'templates/support_triage.yaml')!;
  const r = rebase(text, 'anthropic');
  assert.ok(r.changed.some((c) => c.from === 'gemini-3.5-flash-lite' && c.to === modelFor('anthropic', 'light')));
  assert.ok(r.changed.some((c) => c.from === 'gemini-4-hydrogen' && c.to === modelFor('anthropic', 'standard')));
  for (const c of r.changed) {
    const before = text.split('\n')[c.line - 1];
    const after = r.text.split('\n')[c.line - 1 - r.removed.filter((x) => x.to < c.line).reduce((n, x) => n + x.to - x.from + 1, 0)];
    assert.equal(after, before.replace(c.from, c.to));
  }
});

test('Ollama with no local model moves nothing and says so', () => {
  const { text } = files.find((f) => f.rel === 'templates/support_triage.yaml')!;
  const r = rebase(text, 'ollama');
  assert.equal(r.text, text);
  assert.equal(r.changed.length, 0);
  assert.match(r.notes.join(' '), /local model/);
});

const SYNTH = `syndicate_name: "T"   # a comment
orchestrator:
  name: "Lead"
  model: 'gemini-3.8-flash'   # standard
  instruction: |
    model: gemini-3.8-flash stays: this is prose.
  tools: ["google_search", "web_search", "url_context"]
  sampling:
    temperature: 0.2
    max_output_tokens: 1024
subagents:
  - name: "Inherits"
    description: "Runs on the orchestrator's model."
    instruction: "Hi"
    sampling:
      temperature: 0.3
    tools:
      - google_search
      - generate_image
  - name: "Local"
    description: "Stays local."
    model: ollama/qwen3:8b
    instruction: "Hi"
  - name: "Typed"
    description: "A model the table does not know."
    model: gemini-2.0-pro-exp
    instruction: "Hi"
`;

test('a synthetic file: tools, settings, inheritance, quoting and kept models', () => {
  validate(SYNTH, 'synth.yaml');
  const r = rebase(SYNTH, 'anthropic');
  validate(r.text, 'synth.yaml');
  assertUntouched(SYNTH, r, 'synth');
  const out = parseYaml(r.text);
  assert.equal(out.orchestrator.model, 'claude-sonnet-5-5');
  assert.match(r.text, /model: 'claude-sonnet-5-5'   # standard/, 'quotes and the trailing comment stay');
  assert.match(r.text, /model: gemini-3\.8-flash stays: this is prose\./);
  assert.deepEqual(out.orchestrator.tools, ['web_search', 'web_extract'], 'google_search beside web_search goes; url_context becomes web_extract');
  assert.deepEqual(out.orchestrator.sampling, { max_output_tokens: 1024 }, 'Claude does not use temperature');
  assert.equal(out.subagents[0].sampling, undefined, 'an emptied sampling block goes, on the subagent that inherits the model');
  assert.deepEqual(out.subagents[0].tools, ['web_search', 'generate_image']);
  assert.equal(out.subagents[1].model, 'ollama/qwen3:8b');
  assert.equal(out.subagents[2].model, 'gemini-2.0-pro-exp');
  assert.deepEqual(r.kept.map((k) => k.path), ['subagents[1].model', 'subagents[2].model']);
  assert.ok(r.notes.some((n) => /Images still need a Gemini key/.test(n)));
  assert.ok(r.notes.some((n) => /^Lead: Model set to claude-sonnet-5-5: removed temperature 0\.2/.test(n)));
  assert.equal(r.removed.length, 2, 'two line ranges: the orchestrator temperature and the subagent sampling block');
  assert.ok(r.tools.some((t) => t.from === 'google_search' && t.to === null));
  assert.equal(needsGemini(SYNTH, 'anthropic'), 'Images need a Gemini key');
  assert.deepEqual([...basesOf(SYNTH)].sort(), ['gemini', 'ollama']);
  assert.deepEqual([...basesOf(r.text)].sort(), ['anthropic', 'gemini', 'ollama']);
});

test('on Kimi, DeepSeek and Ollama an agent with web_search is said not to search', () => {
  for (const base of ['moonshot', 'deepseek', 'ollama'] as const) {
    const r = rebase(SYNTH, base, { local: LOCAL });
    validate(r.text, 'synth.yaml');
    assert.ok(r.notes.some((n) => /^Lead reads pages but does not search/.test(n)), `${base}: ${r.notes.join(' | ')}`);
    assert.ok(r.notes.some((n) => /^Inherits cannot search/.test(n)), `${base}: ${r.notes.join(' | ')}`);
  }
  assert.ok(!rebase(SYNTH, 'openai').notes.some((n) => /does not search|do not search/.test(n)));
});

test('code_execution keeps its agent on Gemini, and a file that needs Gemini for it says so', () => {
  const text = `syndicate_name: "C"\norchestrator:\n  name: "Lead"\n  model: "gemini-3.8-flash"\n  code_execution: "gemini"\n  instruction: "Hi"\nsubagents:\n  - name: "Helper"\n    description: "d"\n    model: "gemini-3.5-flash-lite"\n    instruction: "Hi"\n`;
  validate(text, 'c.yaml');
  const r = rebase(text, 'openai');
  validate(r.text, 'c.yaml');
  assert.deepEqual(r.kept.map((k) => k.path), ['orchestrator.model']);
  assert.deepEqual(r.changed.map((c) => c.to), ['gpt-6-luna']);
  assert.equal(needsGemini(text, 'openai'), 'Code execution needs a Gemini key');
});

test('thinkingConfig keeps its agent on Gemini, where alone the file loads (ADR 0173)', () => {
  const text = `syndicate_name: "T"\norchestrator:\n  name: "Lead"\n  model: "gemini-3.8-flash"\n  instruction: "Hi"\nsubagents:\n  - name: "Thinker"\n    description: "d"\n    thinkingConfig:\n      thinkingLevel: LOW\n    instruction: "Hi"\n  - name: "Helper"\n    description: "d"\n    model: "gemini-3.5-flash-lite"\n    instruction: "Hi"\n`;
  validate(text, 't.yaml');
  const r = rebase(text, 'openai');
  // The subagent inherits the orchestrator's model, so the orchestrator stays; the rebased file still loads.
  validate(r.text, 't.yaml');
  assert.deepEqual(r.kept.map((k) => [k.path, k.why]), [['orchestrator.model', "thinkingConfig is Gemini's own payload, so this agent stays on Gemini; write reasoning to move it."]]);
  assert.deepEqual(r.changed.map((c) => c.to), ['gpt-6-luna']);
  assert.equal(needsGemini(text, 'openai'), 'thinkingConfig needs a Gemini key');
});

test("from: 'any' moves every tiered model; the default moves Gemini's alone", () => {
  const text = `syndicate_name: "A"\norchestrator:\n  name: "Lead"\n  model: claude-sonnet-4-6\n  instruction: "Hi"\nsubagents:\n  - name: "Fast"\n    description: "d"\n    model: gemini-3.5-flash-lite\n    instruction: "Hi"\n`;
  assert.deepEqual(rebase(text, 'openai').changed.map((c) => c.to), ['gpt-6-luna']);
  assert.deepEqual(rebase(text, 'openai', { from: 'any' }).changed.map((c) => c.to), ['gpt-6.1-sol', 'gpt-6-luna']);
  assert.equal(needsGemini(text, 'openai'), null);
  assert.equal(needsGemini(text, 'gemini'), null);
});

test('a file that does not parse comes back as it was, with a note', () => {
  const r = rebase('orchestrator: [unclosed', 'anthropic');
  assert.equal(r.text, 'orchestrator: [unclosed');
  assert.equal(r.notes.length, 1);
});

test('settings come out by whole lines: an emptied block, the v1 spelling, and a block that ends the agent before a comment', () => {
  const text = `syndicate_name: "S"
orchestrator:
  name: "Lead"
  model: gemini-3.8-flash
  instruction: "Hi"
  sampling:
    temperature: 0.2
    top_p: 0.9

# A comment after the orchestrator.
subagents:
  - name: "Old"
    description: "d"
    model: gemini-3.5-flash-lite
    instruction: "Hi"
    generateContentConfig:
      temperature: 0.1   # v1
      maxOutputTokens: 512
`;
  const r = rebase(text, 'anthropic');
  validate(r.text, 's.yaml');
  assertUntouched(text, r, 'settings');
  const out = parseYaml(r.text);
  assert.equal(out.orchestrator.sampling, undefined);
  assert.deepEqual(out.subagents[0].generateContentConfig, { maxOutputTokens: 512 });
  assert.match(r.text, /\n\n# A comment after the orchestrator\.\nsubagents:/);
  assert.deepEqual(r.removed.map((x) => [x.from, x.to, x.path]), [[6, 8, 'orchestrator.sampling'], [17, 17, 'subagents[0].generateContentConfig.temperature']]);
});

test('a setting in a flow mapping stays, with a note to remove it', () => {
  const text = `syndicate_name: "F"\norchestrator:\n  name: "Lead"\n  model: gemini-3.8-flash\n  instruction: "Hi"\n  sampling: { temperature: 0.2, max_output_tokens: 100 }\nsubagents: []\n`;
  const r = rebase(text, 'anthropic');
  validate(r.text, 'f.yaml');
  assertUntouched(text, r, 'flow sampling');
  assert.match(r.text, /sampling: \{ temperature: 0\.2, max_output_tokens: 100 \}/);
  assert.ok(r.notes.some((n) => /does not use temperature 0\.2; remove it/.test(n)), r.notes.join(' | '));
});

test('flow tool lists: adjacent duplicates go with their commas, at the head and at the tail', () => {
  const at = (tools: string) => `syndicate_name: "L"\norchestrator:\n  name: "Lead"\n  model: gemini-3.8-flash\n  instruction: "Hi"\n  tools: ${tools}\nsubagents: []\n`;
  const cases: Array<[string, string[]]> = [
    ['[google_search, url_context, web_search, web_extract]', ['web_search', 'web_extract']],
    ['[web_search, web_extract, google_search, url_context]', ['web_search', 'web_extract']],
    ['["web_search", "google_search", "web_extract", "url_context"]', ['web_search', 'web_extract']],
    ['[google_search, url_context]', ['web_search', 'web_extract']],
  ];
  for (const [tools, want] of cases) {
    const r = rebase(at(tools), 'openai');
    validate(r.text, 'l.yaml');
    assertUntouched(at(tools), r, tools);
    assert.deepEqual(parseYaml(r.text).orchestrator.tools, want, tools);
  }
});

test('fallback_model, context.summary_model and memory_extraction_model move with the file', () => {
  const text = `syndicate_name: "M"
memory_system: "long-term"
memory_extraction_model: gemini-3.5-flash-lite
orchestrator:
  name: "Lead"
  model: gemini-3.8-flash
  fallback_model: gemini-3.5-flash-lite
  context:
    summary_model: gemini-3.5-flash-lite
  instruction: "Hi"
subagents: []
`;
  validate(text, 'm.yaml');
  const r = rebase(text, 'anthropic');
  validate(r.text, 'm.yaml');
  assertUntouched(text, r, 'model keys');
  const out = parseYaml(r.text);
  assert.deepEqual([out.memory_extraction_model, out.orchestrator.model, out.orchestrator.fallback_model, out.orchestrator.context.summary_model],
    ['claude-haiku-4-5', 'claude-sonnet-5-5', 'claude-haiku-4-5', 'claude-haiku-4-5']);
  assert.deepEqual([...basesOf(r.text)], ['anthropic']);
});
