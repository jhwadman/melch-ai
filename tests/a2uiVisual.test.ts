/**
 * tests/a2uiVisual.test.ts — `emit_visual` and the A2UI artifact (ADR 0173).
 *
 * The tool accepts or refuses a spec and never answers with a plain string;
 * a turn collects what it accepted (two at most) from the answering run,
 * including an `agent()` run of a script syndicate; the A2A server publishes
 * them as one `a2ui` artifact only while MELCHIZEDEK_A2UI_VISUALS is on and
 * the request's message declared a renderer for the engine's catalog; and the
 * task as the 0.3 REST route serves it matches tests/fixtures/a2ui_task_v1.json,
 * the shape a client parser is written against. Offline: scripted models, a
 * server on 127.0.0.1.
 */

process.env.OTEL_CONSOLE_SPANS = 'false';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Server } from 'node:http';

import { createA2AApp } from '../lib/a2a/app.ts';
import type { A2AApp } from '../lib/a2a/app.ts';
import { A2UI_EXTENSION_URI, VISUALS_CATALOG_ID, a2uiVisualsEnabled, rendersVisuals, visualMessages } from '../lib/a2ui/messages.ts';
import { requestMetadata } from '../lib/observability/metadata.ts';
import { runSyndicateTurn } from '../lib/runtime/syndicateTurn.ts';
import { InProcessSessionService } from '../lib/runtime/sessions.ts';
import { validateSyndicateConfig } from '../lib/syndicateSchema.ts';
import { resolveTools } from '../lib/toolRegistry.ts';
import { emitVisualTool } from '../lib/tools/emitVisualTool.ts';
import type { SyndicateYamlConfig } from '../lib/loadSyndicate.ts';
import { ScriptedLlm, call, text } from './helpers/scriptedLlm.ts';
import { ScriptedModel, answer, shimResolver, toolCall } from './helpers/scriptedModel.ts';

const BARS = { type: 'bars', title: 'Refining margin by region', unit: '$', items: [{ label: 'Gulf', value: 21.4 }, { label: 'Midwest', value: 18.9 }, { label: 'West', value: 30.2 }, { label: 'East', value: 16.1 }] };
const LINE = { type: 'line', title: 'Spread widens', unit: '$', series: [{ name: 'Spread', points: [['2026-11-02', 1], ['2026-11-03', 2], ['2026-11-04', 3], ['2026-11-05', 5]] }] };
const CAPTION = 'Dollars per barrel, latest week';
const CAPABLE = { a2uiRendererCapabilities: { '1.0': { supportedCatalogIds: [VISUALS_CATALOG_ID] } } };
const FIXTURE = fileURLToPath(new URL('./fixtures/a2ui_task_v1.json', import.meta.url));

// ── The tool ────────────────────────────────────────────────────────────────

test('emit_visual accepts a line, bars or price spec and refuses anything else, never with a plain string', async () => {
  assert.deepEqual(await emitVisualTool.execute({ spec: BARS, caption: CAPTION }), { attached: true });
  assert.deepEqual(await emitVisualTool.execute({ spec: JSON.stringify(LINE) }), { attached: true }, 'a spec written as JSON text is read as the object');
  assert.deepEqual(await emitVisualTool.execute({ spec: { type: 'price', ticker: 'AVGO', days: 120, title: 'AVGO' }, caption: 7 }), { attached: true });
  assert.deepEqual(await emitVisualTool.execute({}), { attached: false, reason: 'spec must be a JSON object' });
  assert.deepEqual(await emitVisualTool.execute({ spec: [BARS] }), { attached: false, reason: 'spec must be a JSON object' });
  assert.deepEqual(await emitVisualTool.execute({ spec: 'not json' }), { attached: false, reason: 'spec must be a JSON object' });
  assert.deepEqual(await emitVisualTool.execute({ spec: { type: 'candles' } }), { attached: false, reason: 'spec.type must be price, line or bars' });
  assert.deepEqual(await emitVisualTool.execute({ spec: { type: 'bars', title: 'x'.repeat(200_001) } }), { attached: false, reason: 'spec is too large' });
  assert.equal(resolveTools(['emit_visual']).length, 1, 'a YAML names it as a builtin');
});

test('the switch reads on, true and 1; a renderer is declared only by the exact capabilities shape', () => {
  for (const on of ['on', 'TRUE', ' 1 ']) assert.equal(a2uiVisualsEnabled({ MELCHIZEDEK_A2UI_VISUALS: on }), true, on);
  for (const off of [undefined, '', 'yes', 'off', 'false', '0']) assert.equal(a2uiVisualsEnabled({ MELCHIZEDEK_A2UI_VISUALS: off }), false, String(off));
  assert.equal(rendersVisuals(CAPABLE), true);
  for (const not of [undefined, null, 'x', [], {}, { a2uiRendererCapabilities: [] }, { a2uiRendererCapabilities: { '0.9': { supportedCatalogIds: [VISUALS_CATALOG_ID] } } }, { a2uiRendererCapabilities: { '1.0': { supportedCatalogIds: ['other'] } } }, { a2uiRendererCapabilities: { '1.0': { supportedCatalogIds: VISUALS_CATALOG_ID } } }]) {
    assert.equal(rendersVisuals(not), false, JSON.stringify(not));
  }
});

test('visualMessages writes a surface and a root column holding the caption and the chart', () => {
  assert.deepEqual(visualMessages(2, BARS, CAPTION), [
    { version: '1.0', createSurface: { surfaceId: 'visual-2', catalogId: VISUALS_CATALOG_ID } },
    {
      version: '1.0',
      updateComponents: {
        surfaceId: 'visual-2',
        components: [
          { id: 'root', component: 'Column', children: ['caption', 'chart'] },
          { id: 'caption', component: 'Text', text: CAPTION },
          { id: 'chart', component: 'Chart', spec: BARS },
        ],
      },
    },
  ]);
  const bare = visualMessages(1, LINE)[1]!.updateComponents as { components: Array<{ id: string; children?: string[] }> };
  assert.deepEqual(bare.components.map((c) => c.id), ['root', 'chart']);
  assert.deepEqual(bare.components[0]!.children, ['chart']);
});

test("the renderer declaration is not request metadata, and is skipped without a warning", () => {
  const warnings: string[] = [];
  assert.deepEqual(requestMetadata([{ ...CAPABLE, team: 'desk' }], { warn: (m) => warnings.push(m) }), { team: 'desk' });
  assert.deepEqual(warnings, []);
});

// ── The turn ────────────────────────────────────────────────────────────────

function chartist(script: ConstructorParameters<typeof ScriptedModel>[1]) {
  return new ScriptedModel('chartist', script);
}

async function runTurn(config: SyndicateYamlConfig, models: Record<string, ScriptedModel>, sessionId: string) {
  return runSyndicateTurn({
    config,
    parts: [{ text: 'chart it' }],
    appName: 'visuals',
    userId: 'u',
    sessionId,
    sessionService: new InProcessSessionService(),
    compile: { resolveModel: shimResolver(models) },
    trace: false,
  });
}

const SOLO = { syndicate_name: 'Solo', orchestrator: { name: 'Chartist', model: 'scripted/chartist', instruction: 'Chart.', tools: ['emit_visual'] }, subagents: [] } as unknown as SyndicateYamlConfig;

test('turn: an accepted emit_visual call is on the result with its agent; a refused one is not; the answer stays the prose', async () => {
  const model = chartist((_req, n) => {
    if (n === 1) return toolCall('emit_visual', { spec: BARS, caption: CAPTION });
    if (n === 2) return toolCall('emit_visual', { spec: { type: 'pie' } });
    return answer('West leads at $30.20.');
  });
  const r = await runTurn(SOLO, { chartist: model }, 's-solo');
  assert.equal(r.status, 'completed', JSON.stringify(r.error));
  assert.equal(r.text, 'West leads at $30.20.');
  assert.deepEqual(r.visuals, [{ type: 'visual', agent: 'Chartist', spec: BARS, caption: CAPTION }]);
});

test('turn: a tool result is never relayed as the answer, and a turn keeps two visuals at most', async () => {
  const silent = chartist((_req, n) => (n === 1 ? toolCall('emit_visual', { spec: BARS }) : answer('')));
  const quiet = await runTurn(SOLO, { chartist: silent }, 's-silent');
  assert.doesNotMatch(quiet.text, /attached/);

  const many = chartist((_req, n) => (n <= 3 ? toolCall('emit_visual', { spec: { ...LINE, title: `Chart ${n}` } }) : answer('Three charts asked for.')));
  const r = await runTurn(SOLO, { chartist: many }, 's-many');
  assert.deepEqual(r.visuals?.map((v) => v.spec.title), ['Chart 1', 'Chart 2']);

  const none = await runTurn(SOLO, { chartist: chartist(() => answer('No chart.')) }, 's-none');
  assert.equal(none.visuals, undefined);
});

test("turn: a script syndicate's agent() run carries its visual to the result", async () => {
  const config = validateSyndicateConfig({
    syndicate_name: 'Desk',
    script: { source: `export default async ({ message, agent }) => agent('Analyst', message)`, models: [] },
    orchestrator: { name: 'Triage', model: 'scripted/triage', instruction: 'Classify.' },
    subagents: [{ name: 'Analyst', model: 'scripted/chartist', instruction: 'Chart.', description: 'charts', tools: ['emit_visual'] }],
  });
  const model = chartist((_req, n) => (n === 1 ? toolCall('emit_visual', { spec: LINE }) : answer('The spread widened to $5.')));
  // A script runs in the engine's sandbox, which the operator turns on.
  const sandbox = process.env.MELCHIZEDEK_CODE_SANDBOX;
  process.env.MELCHIZEDEK_CODE_SANDBOX = 'on';
  let r;
  try {
    r = await runTurn(config, { chartist: model, triage: new ScriptedModel('triage', () => answer('unused')) }, 's-script');
  } finally {
    if (sandbox === undefined) delete process.env.MELCHIZEDEK_CODE_SANDBOX;
    else process.env.MELCHIZEDEK_CODE_SANDBOX = sandbox;
  }
  assert.equal(r.status, 'completed', JSON.stringify(r.error));
  assert.equal(r.text, 'The spread widened to $5.');
  assert.deepEqual(r.visuals, [{ type: 'visual', agent: 'Analyst', spec: LINE }]);
});

test("turn: a router script's route into a referenced single-agent syndicate, called in the conversation, carries the visual", async () => {
  // The shape of a deployed router: Triage classifies, then agent(route, null, { conversation: true }) runs a member that is its own YAML.
  const member = validateSyndicateConfig({
    syndicate_name: 'Analyst Desk',
    orchestrator: { name: 'Consultant', model: 'scripted/chartist', instruction: 'Chart.', tools: ['emit_visual'] },
    subagents: [],
  });
  const router = validateSyndicateConfig({
    syndicate_name: 'Router',
    script: { source: `export default async ({ message, agent }) => { await agent('Triage', message); return agent('Analyst', null, { conversation: true }); }`, models: [] },
    orchestrator: { name: 'Triage', model: 'scripted/triage', instruction: 'Classify.' },
    subagents: [{ name: 'Analyst', description: 'the analyst', yaml_reference: 'analyst.yaml' }],
  });
  const model = chartist((_req, n) => (n === 1 ? toolCall('emit_visual', { spec: BARS, caption: CAPTION }) : answer('West leads at $30.20.')));
  const sandbox = process.env.MELCHIZEDEK_CODE_SANDBOX;
  process.env.MELCHIZEDEK_CODE_SANDBOX = 'on';
  let r;
  try {
    r = await runSyndicateTurn({
      config: router,
      parts: [{ text: 'chart it' }],
      appName: 'visuals',
      userId: 'u',
      sessionId: 's-router',
      sessionService: new InProcessSessionService(),
      compile: { resolveModel: shimResolver({ chartist: model, triage: new ScriptedModel('triage', () => answer('Analyst')) }), loadNested: () => member },
      trace: false,
    });
  } finally {
    if (sandbox === undefined) delete process.env.MELCHIZEDEK_CODE_SANDBOX;
    else process.env.MELCHIZEDEK_CODE_SANDBOX = sandbox;
  }
  assert.equal(r.status, 'completed', JSON.stringify(r.error));
  assert.equal(r.text, 'West leads at $30.20.');
  assert.equal(r.visuals?.length, 1, JSON.stringify(r.visuals));
  assert.deepEqual(r.visuals![0]!.spec, BARS);
  assert.equal(r.visuals![0]!.caption, CAPTION);
});

// ── The wire ────────────────────────────────────────────────────────────────

const SECRET = 'test-secret-0123456789abcdef0123456789'; // gitleaks:allow (test fixture)
const dir = mkdtempSync(join(tmpdir(), 'melch-a2ui-'));
writeFileSync(join(dir, 'chart.yaml'), ['syndicate_name: Chart', 'memory_system: session-only', 'orchestrator:', '  name: Chartist', '  model: scripted/chart', '  instruction: Chart.', '  tools: [emit_visual]', 'subagents: []'].join('\n'));

let built: A2AApp;
let server: Server;
let base = '';
const savedDir = process.env.MELCHIZEDEK_AGENTS_DIR;
const savedSwitch = process.env.MELCHIZEDEK_A2UI_VISUALS;

before(async () => {
  process.env.MELCHIZEDEK_AGENTS_DIR = dir;
  built = await createA2AApp({
    defaultSyndicate: 'chart.yaml',
    serverSecret: SECRET,
    storage: { sessionService: new InProcessSessionService() },
    keyMode: 'byok',
    resolveModel: () => new ScriptedLlm('scripted/chart', (_req, n) => (n === 1 ? call('emit_visual', { spec: BARS, caption: CAPTION }) : text('West leads at $30.20.'))),
    log: () => {},
    warn: () => {},
  });
  server = await new Promise((resolve) => {
    const s = built.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

after(() => {
  server?.close();
  if (savedDir === undefined) delete process.env.MELCHIZEDEK_AGENTS_DIR;
  else process.env.MELCHIZEDEK_AGENTS_DIR = savedDir;
  if (savedSwitch === undefined) delete process.env.MELCHIZEDEK_A2UI_VISUALS;
  else process.env.MELCHIZEDEK_A2UI_VISUALS = savedSwitch;
});

const headers = { Authorization: `Bearer ${SECRET}`, 'X-API-Key': 'caller-key', 'Content-Type': 'application/json' };

/** One turn over the 0.3 REST route, the way a polling client makes it: send, then read the task until it is final. */
async function restTurn(metadata?: Record<string, unknown>): Promise<any> {
  const sent = await fetch(`${base}/chart/a2a/rest/v1/message:send`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      message: { messageId: crypto.randomUUID(), role: 'ROLE_USER', content: [{ text: 'chart it' }], ...(metadata ? { metadata } : {}) },
      configuration: { blocking: false },
    }),
  });
  assert.ok([200, 201, 202].includes(sent.status), `send: ${sent.status} ${await sent.clone().text()}`);
  const id = ((await sent.json()) as any).task.id as string;
  for (let i = 0; i < 100; i++) {
    const task = (await (await fetch(`${base}/chart/a2a/rest/v1/tasks/${id}?historyLength=100`, { headers })).json()) as any;
    if (/COMPLETED|FAILED|CANCEL|REJECTED/.test(String(task.status?.state).toUpperCase())) return task;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('the task never finished');
}

/** The task with what differs between runs replaced, so it can be compared with the fixture. */
function stable(task: any): unknown {
  const ids = new Map<string, string>();
  const named = (value: string, kind: string) => ids.get(value) ?? (ids.set(value, `<${kind}>`), `<${kind}>`);
  const walk = (value: unknown, key = ''): unknown => {
    if (Array.isArray(value)) return value.map((v) => walk(v));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
    if (typeof value !== 'string') return value;
    if (key === 'taskId') return named(value, 'task');
    if (key === 'contextId') return named(value, 'context');
    if (key === 'messageId') return '<message>';
    if (key === 'timestamp') return '<timestamp>';
    return value;
  };
  // Only the task's own id: a component's id (root, caption, chart) is part of the contract.
  return { ...(walk(task) as object), id: named(task.id, 'task') };
}

test('wire: no artifact while the switch is off, or for a client that declared no renderer; the card lists the extension only when on', async () => {
  delete process.env.MELCHIZEDEK_A2UI_VISUALS;
  const off = await restTurn(CAPABLE);
  assert.match(String(off.status.state), /COMPLETED/i);
  assert.equal((off.artifacts ?? []).length, 0);
  const cardOff = (await (await fetch(`${base}/chart/.well-known/agent-card.json`, { headers })).json()) as any;
  assert.deepEqual(cardOff.capabilities.extensions ?? [], []);

  process.env.MELCHIZEDEK_A2UI_VISUALS = 'on';
  const plain = await restTurn();
  assert.match(String(plain.status.state), /COMPLETED/i);
  assert.equal((plain.artifacts ?? []).length, 0);
  const cardOn = (await (await fetch(`${base}/chart/.well-known/agent-card.json`, { headers })).json()) as any;
  assert.deepEqual(cardOn.capabilities.extensions, [{ uri: A2UI_EXTENSION_URI, description: 'Charts as A2UI v1.0 surfaces', required: false, params: { supportedCatalogIds: [VISUALS_CATALOG_ID] } }]);
});

test('wire: a capable client gets the a2ui artifact beside the text answer, as the fixture records it', async () => {
  process.env.MELCHIZEDEK_A2UI_VISUALS = 'on';
  const task = await restTurn(CAPABLE);
  assert.match(String(task.status.state), /COMPLETED/i);
  const artifact = task.artifacts.find((a: any) => a.artifactId === 'a2ui');
  assert.ok(artifact, JSON.stringify(task.artifacts));
  assert.deepEqual(artifact.metadata, { mimeType: 'application/a2ui+json', a2uiVersion: '1.0' });
  assert.equal(artifact.parts.length, 1);
  // The 0.3 wire wraps an array data value and drops the part's own metadata: the artifact's is what a client keys on.
  assert.deepEqual(artifact.parts[0].data.data.value, visualMessages(1, BARS, CAPTION));

  const seen = stable(task);
  if (process.env.UPDATE_FIXTURES === '1') writeFileSync(FIXTURE, `${JSON.stringify(seen, null, 2)}\n`);
  assert.deepEqual(seen, JSON.parse(readFileSync(FIXTURE, 'utf8')));
});
