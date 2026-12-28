/**
 * tests/packageSurface.test.ts — the published package surface (WS1-12,
 * ADR 0068, ADR 0107): the `melchizedek-agents/model` entry is the model
 * layer alone, every path in the exports map resolves after the package
 * build, the build serves every shipped syndicate and refuses the removed
 * adk runtime by name, and the build loads from CommonJS through require().
 *
 * For ./model:
 *   1. the source's runtime import graph (static imports that are not
 *      `import type`) reaches neither the compiler nor the runtime, and
 *      names @google/ only in the Gemini adapter;
 *   2. a child process imports the entry, from source and from the build,
 *      and builds a Claude and an Ollama request through it (fetch is
 *      stubbed; nothing leaves the process);
 *   3. the built declaration files it exposes name no @google/ package but
 *      the Gemini SDK.
 *
 * The build goes to a temporary directory under the repo root (so the
 * compiled files resolve the repo's node_modules) and is removed after.
 */

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { ROOT, runtimeImportsOf } from './helpers/importGraph.ts';
import { everyExampleTurnScript, lastJson, runChild } from './helpers/childProcess.ts';
import { GeminiAdapter, OllamaAdapter, ClaudeAdapter, resolveAdapter, resolveAdapterWithFallback, FallbackAdapter } from '../lib/model.ts';

const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
  version: string;
  exports: Record<string, string>;
};

/** A Google package other than the Gemini SDK. */
const isOtherGoogle = (spec: string): boolean => spec.startsWith('@google/') && spec !== '@google/genai';

/** The module a static import or export-from statement names. */
function specifierOf(statement: string): string {
  return /['"]([^'"]+)['"]\s*$/.exec(statement)![1];
}

/** Every module reachable from `entry` through runtime (non-type) static imports, with the specifiers each names. */
function runtimeGraph(entry: string): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  const pending = [path.resolve(ROOT, entry)];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (graph.has(file)) continue;
    const specs = runtimeImportsOf(file).map(specifierOf);
    graph.set(file, specs);
    for (const s of specs) if (s.startsWith('.')) pending.push(path.resolve(path.dirname(file), s));
  }
  return graph;
}

// ── 1. The source's runtime import graph ─────────────────────────────────────

test('./model: its runtime import graph is the model layer, and names @google/ only in the Gemini adapter', () => {
  const graph = runtimeGraph('lib/model.ts');
  const google = [...graph].flatMap(([file, specs]) => specs.filter((s) => s.startsWith('@google/')).map((s) => `${path.relative(ROOT, file)} → ${s}`));
  const allowed = new Set(['lib/models/geminiAdapter.ts → @google/genai', 'lib/models/genaiMapping.ts → @google/genai']);
  assert.deepEqual(google.filter((line) => !allowed.has(line)), []);
  assert.ok(google.length > 0, 'control: the walk sees the Gemini SDK where it is');
  const files = new Set([...graph.keys()].map((f) => path.relative(ROOT, f)));
  for (const unwanted of ['lib/compile.ts', 'lib/compileNative.ts', 'lib/models/registry.ts', 'lib/runtime/syndicateTurn.ts', 'lib/runtime/native/agentLoop.ts']) {
    assert.ok(!files.has(unwanted), `${unwanted} is reached from lib/model.ts`);
  }
  for (const wanted of ['lib/models/claudeAdapter.ts', 'lib/models/grokAdapter.ts', 'lib/models/geminiAdapter.ts', 'lib/models/fallbackAdapter.ts', 'lib/tools/xaiSearchParams.ts']) {
    assert.ok(files.has(wanted), `${wanted} is not reached from lib/model.ts`);
  }
});

// ── The Gemini choice through ./model ────────────────────────────────────────

async function withEnv(vars: Record<string, string | undefined>, fn: () => void | Promise<void>): Promise<void> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('./model resolves a Gemini id to GeminiAdapter, and refuses the removed `adk` adapter by name', async () => {
  await withEnv({ GOOGLE_GENAI_API_KEY: 'fixture-gemini', GEMINI_ADAPTER: undefined, MODEL_GATEWAY: undefined }, () => {
    assert.ok(resolveAdapter('gemini-3.5-flash') instanceof GeminiAdapter);
    assert.ok(resolveAdapter('gemini-3.5-flash', { gemini: 'engine' }) instanceof GeminiAdapter);
    assert.throws(() => resolveAdapter('gemini-3.5-flash', { gemini: 'adk' as never }), /removed in melchizedek-agents 1\.0\.0/);
  });
  await withEnv({ GOOGLE_GENAI_API_KEY: 'fixture-gemini', GEMINI_ADAPTER: 'engine', MODEL_GATEWAY: undefined }, () => {
    assert.ok(resolveAdapter('gemini-3.5-flash') instanceof GeminiAdapter, 'GEMINI_ADAPTER=engine is accepted and changes nothing');
  });
  await withEnv({ GOOGLE_GENAI_API_KEY: 'fixture-gemini', GEMINI_ADAPTER: 'adk', ANTHROPIC_API_KEY: 'fixture-anthropic', MODEL_GATEWAY: undefined }, () => {
    assert.throws(() => resolveAdapter('gemini-3.5-flash'), /GEMINI_ADAPTER asks for the ADK Gemini adapter, which was removed in melchizedek-agents 1\.0\.0/);
    assert.ok(resolveAdapter('claude-sonnet-4-6') instanceof ClaudeAdapter, 'GEMINI_ADAPTER touches only Gemini ids');
  });
  await withEnv({ GOOGLE_GENAI_API_KEY: 'fixture-gemini', GEMINI_ADAPTER: 'genai', MODEL_GATEWAY: undefined }, () => {
    assert.throws(() => resolveAdapter('gemini-3.5-flash'), /GEMINI_ADAPTER must be "engine"/);
  });
});

test('./model resolves the other prefixes and a fallback pair', async () => {
  await withEnv({ ANTHROPIC_API_KEY: 'fixture-anthropic', GOOGLE_GENAI_API_KEY: 'fixture-gemini', GEMINI_ADAPTER: undefined, MODEL_GATEWAY: undefined }, () => {
    assert.ok(resolveAdapter('ollama/qwen3:8b') instanceof OllamaAdapter);
    assert.ok(resolveAdapter('claude-sonnet-4-6') instanceof ClaudeAdapter);
    const pair = resolveAdapterWithFallback('claude-sonnet-4-6', 'gemini-3.5-flash');
    assert.ok(pair instanceof FallbackAdapter);
  });
});

// ── 2 and 3. The build ───────────────────────────────────────────────────────

let out = '';

before(() => {
  out = fs.mkdtempSync(path.join(ROOT, '.pkgsurface-'));
  const tsc = path.join(ROOT, 'node_modules', '.bin', 'tsc');
  execFileSync(tsc, ['-p', path.join(ROOT, 'tsconfig.build.json'), '--outDir', out], { cwd: ROOT, stdio: 'pipe' });
});

after(() => {
  if (out) fs.rmSync(out, { recursive: true, force: true });
});

test('every path in the exports map resolves after the build', () => {
  assert.equal(PKG.exports['./model'], './dist/lib/model.js');
  const missing: string[] = [];
  for (const [key, target] of Object.entries(PKG.exports)) {
    if (!target.startsWith('./dist/')) {
      if (!fs.existsSync(path.join(ROOT, target))) missing.push(`${key} → ${target}`);
      continue;
    }
    const built = path.join(out, target.slice('./dist/'.length));
    if (built.includes('*')) {
      const dir = path.dirname(built);
      const suffix = path.basename(built).replaceAll('*', '');
      const matches = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(suffix)) : [];
      if (matches.length === 0) missing.push(`${key} → ${target}`);
    } else {
      if (!fs.existsSync(built)) missing.push(`${key} → ${target}`);
      if (built.endsWith('.js') && !fs.existsSync(built.replace(/\.js$/, '.d.ts'))) missing.push(`${key} → ${target} (no .d.ts)`);
    }
  }
  assert.deepEqual(missing, []);
});

test('the built ./model declarations name no Google package but the Gemini SDK', () => {
  const seen = new Set<string>();
  const pending = [path.join(out, 'lib', 'model.d.ts')];
  const other: string[] = [];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const statement of runtimeImportsOf(file).concat(typeImportsOf(file))) {
      const spec = specifierOf(statement);
      if (isOtherGoogle(spec)) other.push(`${path.relative(out, file)} → ${spec}`);
      if (spec.startsWith('.')) pending.push(path.resolve(path.dirname(file), spec.replace(/\.(?:ts|js)$/, '.d.ts')));
    }
  }
  assert.ok(seen.size > 10, `walked ${seen.size} declaration files`);
  assert.deepEqual(other, []);
});

/** The `import type` / `export type ... from` statements in a file (runtimeImportsOf leaves these out). */
function typeImportsOf(file: string): string[] {
  const code = fs.readFileSync(file, 'utf8');
  return code.match(/^\s*(?:import|export)\s+type\b[^;]*?\bfrom\s*['"][^'"]+['"]/gm) ?? [];
}

/** The child process for ./model: a fixture Anthropic key. */
const child = (script: string) => runChild(script, { env: { ANTHROPIC_API_KEY: 'fixture-anthropic' } });

/** Imports the entry, stubs fetch, and builds one Claude and one Ollama request through it. */
function buildRequestsScript(entry: string): string {
  return `
    const m = await import(${JSON.stringify(pathToFileURL(entry).href)});
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: 'stubbed' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    };
    const req = { model: '', messages: [{ role: 'user', parts: [{ type: 'text', text: 'hello' }] }] };
    const finals = [];
    for (const adapter of [new m.ClaudeAdapter({ model: 'claude-sonnet-4-6' }), new m.OllamaAdapter({ model: 'ollama/qwen3:8b', baseUrl: 'http://127.0.0.1:9/v1' })]) {
      for await (const r of adapter.generate({ ...req, model: adapter.model })) if (r.partial === false) finals.push(r.error?.code ?? 'ok');
    }
    console.log(JSON.stringify({ calls: calls.map((c) => ({ host: new URL(c.url).host, path: new URL(c.url).pathname, model: c.body.model })), finals }));
  `;
}

function assertBuiltRequests(stdout: string): void {
  const line = stdout.trim().split('\n').at(-1) ?? '';
  const got = JSON.parse(line) as { calls: Array<{ host: string; path: string; model: string }>; finals: string[] };
  assert.equal(got.finals.length, 2, 'each adapter ends its call with one final');
  const claude = got.calls.find((c) => c.host === 'api.anthropic.com');
  assert.ok(claude, `a Claude request was built: ${line}`);
  assert.equal(claude.path, '/v1/messages');
  assert.equal(claude.model, 'claude-sonnet-4-6');
  const ollama = got.calls.find((c) => c.host === '127.0.0.1:9');
  assert.ok(ollama, `an Ollama request was built: ${line}`);
  assert.equal(ollama.path, '/v1/chat/completions');
  assert.equal(ollama.model, 'qwen3:8b');
}

test('./model loads and builds Claude and Ollama requests (source)', () => {
  const r = child(buildRequestsScript(path.join(ROOT, 'lib', 'model.ts')));
  assert.equal(r.status, 0, r.stderr);
  assertBuiltRequests(r.stdout);
});

test('./model loads and builds Claude and Ollama requests (build)', () => {
  const r = child(buildRequestsScript(path.join(out, 'lib', 'model.js')));
  assert.equal(r.status, 0, r.stderr);
  assertBuiltRequests(r.stdout);
});

// ── The build as a consumer runs it (ADR 0107) ──────────────────────────────

/** Every syndicate the package ships, as loadSyndicate names it. */
const SHIPPED = fs
  .readdirSync(path.join(ROOT, 'config', 'agents'), { recursive: true })
  .map(String)
  .filter((f) => f.endsWith('.yaml') && !f.endsWith('syndicateSchema.yaml') && !f.split(/[\\/]/).includes('decisions'))
  .sort();

test('the build serves every shipped syndicate, and refuses the adk runtime by name before any model call', () => {
  assert.ok(SHIPPED.length >= 30, `${SHIPPED.length} syndicates`);
  const r = runChild(everyExampleTurnScript(out, '.js', SHIPPED));
  assert.equal(r.status, 0, r.stderr.slice(-2000));
  const got = lastJson<{ defaultRuntime: string; calls: number; standIns: string[]; adkCalls: number; turns: Record<string, string>; adkError: string }>(r.stdout);
  assert.equal(got.defaultRuntime, 'native');
  assert.deepEqual(Object.keys(got.turns), SHIPPED);
  const notServed = Object.entries(got.turns).filter(([, status]) => status !== 'completed');
  assert.deepEqual(notServed, [], 'every syndicate completes a turn');
  assert.deepEqual(got.standIns, ['templates/systems_operator.yaml'], 'the one file that needs its MCP server up to complete a turn (ADR 0175)');
  assert.ok(got.calls >= SHIPPED.length, 'every turn called the scripted model');
  assert.match(got.adkError, /^RuntimeRemovedError: .*the adk runtime was removed in melchizedek-agents 1\.0\.0/);
  assert.equal(got.adkCalls, 0);
});

test('the build loads from CommonJS: require() of the main entry and ./model (no top-level await in the graph)', () => {
  const script = [
    "const main = require(process.argv[1] + '/lib/index.js');",
    "const model = require(process.argv[1] + '/lib/model.js');",
    "console.log(JSON.stringify({ runSyndicateTurn: typeof main.runSyndicateTurn, resolveAdapter: typeof model.resolveAdapter }));",
  ].join('\n');
  // require(esm) is on by default from Node 22.12 and 23; the flag turns it on before that (a no-op after).
  const r = spawnSync(process.execPath, ['--experimental-require-module', '--disable-warning=ExperimentalWarning', '-e', script, out], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, r.stderr.slice(-2000));
  assert.deepEqual(lastJson(r.stdout), { runSyndicateTurn: 'function', resolveAdapter: 'function' });
});

// ── Stated entries, imported by the package's name ───────────────────────────

/**
 * Runs `script` (an ES module) in a consumer directory whose
 * node_modules/melchizedek-agents is this package.json over the build, so
 * every import resolves through the exports map exactly as an installed
 * package's would. Prints the script's stdout.
 */
function asConsumer(script: string): ReturnType<typeof spawnSync> {
  const consumer = fs.mkdtempSync(path.join(ROOT, '.pkgconsumer-'));
  try {
    const pkg = path.join(consumer, 'node_modules', 'melchizedek-agents');
    fs.mkdirSync(pkg, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(pkg, 'package.json'));
    fs.symlinkSync(out, path.join(pkg, 'dist'), 'dir');
    // Its own package.json, or the repo's would be the nearest and `melchizedek-agents` would self-resolve to the repo's dist/.
    fs.writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }));
    fs.writeFileSync(path.join(consumer, 'check.mjs'), script);
    return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'check.mjs'], { cwd: consumer, encoding: 'utf8', timeout: 120_000 });
  } finally {
    fs.rmSync(consumer, { recursive: true, force: true });
  }
}

test('./openapi and ./net are stated entries (not the ./tools/* pattern), and the main entry carries the same functions (ADR 0162)', () => {
  assert.equal(PKG.exports['./openapi'], './dist/lib/tools/openapi/parse.js');
  assert.equal(PKG.exports['./net'], './dist/lib/net/addressGuard.js');
  const script = `
import { parseOpenApiSpec, isReadOperation } from 'melchizedek-agents/openapi';
import { checkHost, blockedHostReason } from 'melchizedek-agents/net';
import * as main from 'melchizedek-agents';
const spec = [
  'openapi: 3.0.0',
  'info: { title: Pets, version: "1" }',
  'servers: [{ url: "https://api.pets.example.com/v1" }]',
  'paths:',
  '  /pets:',
  '    get: { operationId: listPets, summary: List the pets, parameters: [{ name: limit, in: query, schema: { type: integer } }], responses: { "200": { description: ok } } }',
  '    post: { operationId: createPet, description: Adds one pet., responses: { "201": { description: ok } } }',
].join('\\n');
const ops = parseOpenApiSpec(spec, 'yaml', { source: 'pets.yaml', prefix: 'zoo' }).map((o) => ({
  name: o.name, method: o.method, path: o.path, baseUrl: o.baseUrl, summary: o.summary ?? null, description: o.description,
  readOnly: o.readOnly, read: isReadOperation(o), parameters: o.parameters.map((p) => [p.name, p.location, p.required]),
}));
let swagger = '';
try { parseOpenApiSpec('swagger: "2.0"\\ninfo: { title: x, version: "1" }\\npaths: {}', 'yaml', { source: 'old.yaml' }); } catch (e) { swagger = e.message; }
console.log(JSON.stringify({
  ops,
  swagger,
  loopback: await checkHost('127.0.0.1'),
  local: blockedHostReason('localhost'),
  publicName: await checkHost('api.pets.example.com', async () => [{ address: '93.184.216.34' }]),
  privateName: await checkHost('api.pets.example.com', async () => [{ address: '10.0.0.5' }]),
  sameFunctions: main.parseOpenApiSpec === parseOpenApiSpec && main.checkHost === checkHost && main.isReadOperation === isReadOperation,
}));
`;
  const r = asConsumer(script);
  assert.equal(r.status, 0, String(r.stderr).slice(-2000));
  const got = lastJson<Record<string, unknown>>(String(r.stdout));
  assert.deepEqual(got.ops, [
    { name: 'zoo_list_pets', method: 'get', path: '/pets', baseUrl: 'https://api.pets.example.com/v1', summary: 'List the pets', description: 'List the pets', readOnly: true, read: true, parameters: [['limit', 'query', false]] },
    { name: 'zoo_create_pet', method: 'post', path: '/pets', baseUrl: 'https://api.pets.example.com/v1', summary: null, description: 'Adds one pet.', readOnly: false, read: false, parameters: [] },
  ]);
  assert.match(String(got.swagger), /openapi old\.yaml: .*Swagger/i);
  assert.equal(got.loopback, 'loopback IPv4');
  assert.equal(got.local, 'local hostname');
  assert.equal(got.publicName, null);
  assert.equal(got.privateName, 'resolves to a private IPv4 address');
  assert.equal(got.sameFunctions, true);
});

test('registeredTools is reachable from the main entry and melchizedek-agents/tools, imported by the package\'s name', () => {
  assert.equal(PKG.exports['./tools'], './dist/lib/toolRegistry.js');
  const script = `
import { registeredTools } from 'melchizedek-agents/tools';
import * as main from 'melchizedek-agents';
const all = registeredTools();
const pick = (n) => { const t = all.find((x) => x.name === n); return t && { kind: t.kind, condition: t.condition ?? null, described: t.description.length > 0 }; };
console.log(JSON.stringify({ same: main.registeredTools === registeredTools, names: all.map((t) => t.name).join(',') === main.registeredToolNames().join(','), web_search: pick('web_search'), web_extract: pick('web_extract'), run_code: pick('run_code') }));
`;
  const r = asConsumer(script);
  assert.equal(r.status, 0, String(r.stderr).slice(-2000));
  assert.deepEqual(lastJson(String(r.stdout)), {
    same: true,
    names: true,
    web_search: { kind: 'provider', condition: null, described: true },
    web_extract: { kind: 'function', condition: null, described: true },
    run_code: { kind: 'conditional', condition: 'MELCHIZEDEK_CODE_SANDBOX=on', described: true },
  });
});

// ── What `files` ships ───────────────────────────────────────────────────────

/** Whether the package.json `files` list ships `rel` (a path from the repo root). */
function shipped(files: string[], rel: string): boolean {
  return files.some((entry) => rel === entry || rel.startsWith(`${entry}/`));
}

test('`files` ships the generated schema: melchizedek-init finds the package root by it, and every shipped modeline points at it', () => {
  const files = (PKG as unknown as { files: string[] }).files;
  // scripts/init.ts packageRoot() walks up to the directory holding this file;
  // without it an installed package's melchizedek-init cannot find its own templates.
  assert.ok(shipped(files, 'config/agents/syndicate.schema.json'), 'config/agents/syndicate.schema.json is not in files');

  const agents = path.join(ROOT, 'config', 'agents');
  const yamls = [
    path.join(agents, 'syndicateSchema.yaml'),
    ...['examples', 'templates'].flatMap((dir) =>
      fs.readdirSync(path.join(agents, dir)).filter((f) => f.endsWith('.yaml')).map((f) => path.join(agents, dir, f)),
    ),
  ].filter((file) => shipped(files, path.relative(ROOT, file).split(path.sep).join('/')));
  const unshipped: string[] = [];
  for (const file of yamls) {
    const modeline = /^# yaml-language-server: \$schema=(\S+)/m.exec(fs.readFileSync(file, 'utf8'));
    if (!modeline || /^[a-z]+:\/\//.test(modeline[1])) continue;
    const target = path.relative(ROOT, path.resolve(path.dirname(file), modeline[1])).split(path.sep).join('/');
    if (!shipped(files, target)) unshipped.push(`${path.relative(ROOT, file)} → ${target}`);
  }
  assert.deepEqual(unshipped, []);
});
