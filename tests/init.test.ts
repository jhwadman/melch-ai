/** melchizedek-init: a shipped template becomes a runnable, valid project file, on the provider whose key is set. */
import { test } from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse as parseYaml } from 'yaml';
import { chooseProvider, initProject, nextSteps, shippedSyndicates } from '../scripts/init.ts';
import { validateSyndicateConfig } from '../lib/syndicateSchema.ts';
import { providerForModel } from '../lib/models/providerMap.ts';
import { loadSyndicate } from '../lib/loadSyndicate.ts';

const fixedRandom = (n: number) => Buffer.alloc(n, 7);

test('templates and examples are listed', () => {
  const { templates, examples } = shippedSyndicates();
  assert.ok(templates.includes('conversational'));
  assert.ok(examples.includes('tutor'));
});

test('a template is copied with a schema modeline, nested files, and a valid result', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  const r = initProject({ template: 'research_brief', as: 'brief', cwd: dir, random: fixedRandom });
  assert.ok(r.written.includes(join('config', 'agents', 'brief.yaml')));
  assert.ok(existsSync(join(dir, 'config', 'agents', 'research_desk.yaml')), 'the nested syndicate comes along');
  const text = readFileSync(join(dir, 'config', 'agents', 'brief.yaml'), 'utf-8');
  assert.match(text, /^# yaml-language-server: \$schema=.*syndicate\.schema\.json/);
  const cfg = loadSyndicate('brief.yaml', { agentsDir: join(dir, 'config', 'agents') });
  assert.ok(cfg.orchestrator.name);
});

test('a long-term memory template gets its own namespace', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  const r = initProject({ template: 'account_memory', cwd: dir, random: fixedRandom });
  assert.match(r.namespace ?? '', /^account_memory\.[a-z2-7]{8}$/);
  const cfg = loadSyndicate('account_memory.yaml', { agentsDir: join(dir, 'config', 'agents') });
  assert.equal(cfg.memory_namespace, r.namespace);
});

test('an existing file is kept unless --force', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  initProject({ template: 'conversational', cwd: dir });
  const target = join(dir, 'config', 'agents', 'conversational.yaml');
  writeFileSync(target, 'mine');
  const r = initProject({ template: 'conversational', cwd: dir });
  assert.deepEqual(r.written, []);
  assert.equal(readFileSync(target, 'utf-8'), 'mine');
  initProject({ template: 'conversational', cwd: dir, force: true });
  assert.notEqual(readFileSync(target, 'utf-8'), 'mine');
});

test('an unknown template is a clear error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  assert.throws(() => initProject({ template: 'nope', cwd: dir }), /--list/);
});

// ── --provider and --model ──────────────────────────────────────────────────


const shippedText = (name: string) => readFileSync(join(import.meta.dirname, '..', 'config', 'agents', 'templates', `${name}.yaml`), 'utf-8');
const copied = (dir: string, name: string) => readFileSync(join(dir, 'config', 'agents', `${name}.yaml`), 'utf-8');
/** Every agent's own model in a copied file, the orchestrator first. */
const models = (text: string): Array<string | undefined> => {
  const doc = parseYaml(text);
  return [doc.orchestrator, ...(doc.subagents ?? [])].map((a: any) => a.model);
};
const withoutModeline = (text: string) => text.replace(/^# yaml-language-server:.*\n/, '');

test('--provider <name>: the default template leaves Ollama for the base\'s light id, and validates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  const r = initProject({ template: 'conversational', cwd: dir, provider: 'anthropic' });
  const text = copied(dir, 'conversational');
  assert.deepEqual(models(text), ['claude-haiku-4-5']);
  assert.ok(!/model: "ollama\//.test(text));
  assert.equal(parseYaml(text).orchestrator.sampling.temperature, undefined, 'Claude does not use temperature: it comes out');
  validateSyndicateConfig(parseYaml(text), 'conversational.yaml');
  assert.equal(r.models[0].changed, 1);
  const gem = mkdtempSync(join(tmpdir(), 'melch-init-'));
  initProject({ template: 'conversational', cwd: gem, provider: 'gemini' });
  assert.deepEqual(models(copied(gem, 'conversational')), ['gemini-3.5-flash-lite']);
});

test('--provider <name>: nested files move the same way, Gemini tiers to the base\'s tiers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  initProject({ template: 'research_brief', cwd: dir, provider: 'openai', random: fixedRandom });
  for (const name of ['research_brief', 'research_desk']) {
    const text = copied(dir, name);
    for (const m of models(text)) if (m) assert.equal(providerForModel(m), 'openai', `${name}: ${m}`);
    validateSyndicateConfig(parseYaml(text), `${name}.yaml`);
  }
  assert.ok(models(copied(dir, 'research_desk')).includes('gpt-6-luna'), 'the light Gemini id became the light OpenAI id');
});

test('--provider ollama, and no provider, keep the file as shipped', () => {
  for (const provider of ['ollama', undefined] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
    initProject({ template: 'support_triage', cwd: dir, provider });
    assert.equal(withoutModeline(copied(dir, 'support_triage')), shippedText('support_triage'), String(provider));
  }
});

test('--model <id>: every agent, nested files included, on that one id', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  const r = initProject({ template: 'research_brief', cwd: dir, model: 'kimi-k3', random: fixedRandom });
  const brief = parseYaml(copied(dir, 'research_brief'));
  assert.equal(brief.orchestrator.model, 'kimi-k3');
  for (const s of brief.subagents) if (!s.yaml_reference && !s.a2a_agent_url && s.model !== undefined) assert.equal(s.model, 'kimi-k3');
  for (const m of models(copied(dir, 'research_desk'))) if (m) assert.equal(m, 'kimi-k3');
  assert.ok(r.models.every((m) => m.changed > 0));
});

test('--provider with --model is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  assert.throws(() => initProject({ template: 'conversational', cwd: dir, provider: 'openai', model: 'gpt-6.1-sol' }), /together/);
});

test('--model refuses what is not a model id, so nothing new enters the YAML', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  for (const model of ['', 'a b', 'x\ninstruction: hi', 'm: n', '"q"']) {
    assert.throws(() => initProject({ template: 'conversational', cwd: dir, model }), /not a model id/, JSON.stringify(model));
  }
});

test('chooseProvider: auto names the variable, never its value; ollama and no key keep the file; an unknown name is a usage error', () => {
  const secret = 'fake-value-never-printed';
  const a = chooseProvider('auto', { DEEPSEEK_API_KEY: secret });
  assert.equal(a.base, 'deepseek');
  assert.match(a.line, /DEEPSEEK_API_KEY/);
  assert.ok(!a.line.includes(secret));
  const gw = chooseProvider('auto', { MODEL_GATEWAY_API_KEY: secret });
  assert.equal(gw.base, 'gemini');
  assert.match(gw.line, /gateway/);
  assert.equal(chooseProvider('auto', {}).base, undefined);
  assert.equal(chooseProvider('auto', { TYPESAFE_API_KEY: secret }).base, undefined, 'TypeSafe is never picked');
  assert.equal(chooseProvider('ollama', { ANTHROPIC_API_KEY: secret }).base, undefined);
  assert.equal(chooseProvider('xai', {}).base, 'xai');
  assert.match(chooseProvider('xai', {}).line, /XAI_API_KEY is not set/);
  assert.throws(() => chooseProvider('typesafe', {}), /Unknown provider/);
  assert.throws(() => chooseProvider('gateway', {}), /Unknown provider/);
});

// The bin itself: no network, no real key. HOME is the temp directory, and the only key is a fake one.
const INIT = join(import.meta.dirname, '..', 'scripts', 'init.ts');
const runInit = (dir: string, args: string[], extra: NodeJS.ProcessEnv = {}) =>
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', INIT, ...args], {
    cwd: dir, encoding: 'utf-8', env: { PATH: process.env.PATH, HOME: dir, ...extra },
  });

test('the bin reads the project .env first, says which variable decided, and never prints the key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  writeFileSync(join(dir, '.env'), 'GOOGLE_GENAI_API_KEY=fake-gemini-in-dotenv\n');
  const r = runInit(dir, []);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /provider: gemini \(GOOGLE_GENAI_API_KEY is set\)/);
  assert.ok(!(r.stdout + r.stderr).includes('fake-gemini-in-dotenv'));
  assert.deepEqual(models(copied(dir, 'conversational')), ['gemini-3.5-flash-lite']);
});

test('the bin with no key keeps the file as shipped', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  const r = runInit(dir, [], { MELCHIZEDEK_DOTENV: 'off' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /none found.*kept as shipped/);
  assert.equal(withoutModeline(copied(dir, 'conversational')), shippedText('conversational'));
});

test('the bin: --provider with --model, or an unknown provider, exits 2 with the usage line', () => {
  for (const args of [['--provider', 'openai', '--model', 'gpt-6.1-sol'], ['--provider', 'nope'], ['--model']]) {
    const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
    const r = runInit(dir, args, { MELCHIZEDEK_DOTENV: 'off' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^Usage: melchizedek-init .*--provider <auto\|name>.*--model <id>/m);
    assert.ok(!existsSync(join(dir, 'config')), 'nothing is written');
  }
});

test('the bin: --help names both flags', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-'));
  const r = runInit(dir, ['--help'], { MELCHIZEDEK_DOTENV: 'off' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /--provider <auto\|name>/);
  assert.match(r.stdout, /--model <id>/);
});

test('the Next: hints go through the dispatcher from a package, and are npm scripts in a clone', () => {
  const pkg = nextSteps('desk', true);
  for (const cmd of ['npx melchizedek-agents doctor', 'npx melchizedek-agents run desk -- "Hello"', 'npx melchizedek-agents serve desk.yaml']) {
    assert.ok(pkg.includes(cmd), `package hint names ${cmd}`);
  }
  assert.deepStrictEqual(pkg.match(/npx melchizedek-(?!agents )\S*/g), null, 'no bare bin name, which npx would look up on the registry');
  assert.ok(!pkg.includes('npm run'));

  const clone = nextSteps('desk', false);
  for (const cmd of ['npm run doctor', 'npm run chat:syndicate -- --syndicate desk', 'npm run start:a2a -- desk.yaml']) {
    assert.ok(clone.includes(cmd), `clone hint names ${cmd}`);
  }
  assert.ok(!clone.includes('npx'));
});

test('run from a clone, init prints the npm-script hints', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-init-next-'));
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', join(import.meta.dirname, '..', 'scripts', 'init.ts')], {
    cwd: dir,
    encoding: 'utf-8',
    env: { ...process.env, GOOGLE_GENAI_API_KEY: '', GEMINI_API_KEY: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', XAI_API_KEY: '', MOONSHOT_API_KEY: '', DEEPSEEK_API_KEY: '', MODEL_GATEWAY_API_KEY: '', MELCHIZEDEK_DOTENV: 'off' },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('npm run chat:syndicate -- --syndicate conversational'), r.stdout);
  assert.ok(!/npx melchizedek-/.test(r.stdout));
});
