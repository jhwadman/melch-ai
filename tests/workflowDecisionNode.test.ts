/**
 * tests/workflowDecisionNode.test.ts — a decision inside an orchestration:
 * a workflow `decision:` node (lib/workflow/decisionNode.ts), a script's
 * decide(), and what publishing, provenance, validate, init and the doctor
 * do with the files they name (lib/decisions/references.ts). Offline: models
 * are scripted and fetch is stubbed.
 */
process.env.OTEL_CONSOLE_SPANS = 'false';
process.env.MELCHIZEDEK_CODE_SANDBOX = 'on';
for (const k of ['MODEL_GATEWAY', 'MODEL_GATEWAY_API_KEY', 'GEMINI_PLATFORM', 'GOOGLE_GENAI_USE_VERTEXAI', 'TYPESAFE_API_KEY']) delete process.env[k];
process.env.GOOGLE_GENAI_API_KEY = 'fixture-server-key';
process.env.MODEL_RETRY_MAX_ATTEMPTS = '1';

import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createA2AApp } from '../lib/a2a/app.ts';
import { describeAgentFile, validateAgentFile } from '../lib/authoring.ts';
import { bundleDecisions, decisionLoader } from '../lib/decisions/references.ts';
import { validateDecisionConfig } from '../lib/decisions/config.ts';
import { runDoctor, renderDoctor } from '../lib/doctor.ts';
import { envSyndicate } from '../lib/envSyndicate.ts';
import { loadSyndicate, nestedLoader } from '../lib/loadSyndicate.ts';
import type { SyndicateYamlConfig } from '../lib/loadSyndicate.ts';
import { configDigest } from '../lib/observability/lineage.ts';
import { publishAgent } from '../lib/registry.ts';
import { InProcessSessionService } from '../lib/runtime/sessions.ts';
import { runSyndicateTurn } from '../lib/runtime/syndicateTurn.ts';
import { validateSyndicateConfig } from '../lib/syndicateSchema.ts';
import { initProject } from '../scripts/init.ts';
import { ROOT } from './helpers/importGraph.ts';
import { ScriptedModel, answer, lastToolResult, requestTexts, shimResolver, toolCall } from './helpers/scriptedModel.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const TRIAGE = {
  decision_name: 'Triage',
  model: 'gemini-decision-2',
  questions: {
    team: { type: 'choice', ask: 'Which team?', options: { billing: 'Money.', technical: 'Bugs.' }, min_confidence: 0.7 },
    urgency: { type: 'score', ask: 'How soon?', levels: ['later', 'today', 'now'] },
    human: { type: 'yes_no', ask: 'Must a person read it?', min_confidence: 0.8 },
  },
};
const decisions: Record<string, Record<string, unknown>> = { 'decisions/triage.yaml': TRIAGE };
const loadFixture = (ref: string) => {
  if (!decisions[ref]) throw new Error(`${ref} not found`);
  return validateDecisionConfig(decisions[ref], ref);
};

type Verdict = { billing?: number; urgency?: [number, number, number]; human?: number };
/** Stubs the provider; each call takes the next verdict, the last one repeating. A number is an HTTP status. */
function provider(...replies: Array<Verdict | number>) {
  const posted: Array<{ key: string | undefined; input: string }> = [];
  globalThis.fetch = (async (_url: unknown, init: any) => {
    const body = JSON.parse(init.body);
    posted.push({ key: init.headers['x-goog-api-key'], input: body.input });
    const r = replies[Math.min(posted.length, replies.length) - 1]!;
    if (typeof r === 'number') return Response.json({ error: { message: 'no' } }, { status: r });
    const b = r.billing ?? 0.95;
    const u = r.urgency ?? [0.1, 0.1, 0.8];
    return Response.json({
      answers: {
        team: { type: 'choice', choice: b >= 0.5 ? 'billing' : 'technical', confidence: Math.max(b, 1 - b), probabilities: { billing: b, technical: 1 - b } },
        urgency: { type: 'score', score: u[1] + 2 * u[2], confidence: Math.max(...u), probabilities: { 0: u[0], 1: u[1], 2: u[2] } },
        human: { type: 'noul', noul: r.human ?? 0.05 },
      },
      usage: { total_input_tokens: 10, total_output_tokens: 0 },
    });
  }) as typeof fetch;
  return posted;
}

const agent = (name: string) => ({ name, description: name, model: `scripted/${name.toLowerCase()}`, instruction: `${name}.` });
function flow(edges: unknown[], node: Record<string, unknown> = {}, over: Record<string, unknown> = {}): SyndicateYamlConfig {
  return validateSyndicateConfig({
    syndicate_name: 'Desk',
    memory_system: 'internal-only',
    orchestrator: agent('Front'),
    subagents: [agent('Money'), agent('Bugs')],
    workflow: { edges, nodes: { Triage: { decision: 'decisions/triage.yaml', route_key: 'team', ...node }, ...(JSON.stringify(edges).includes('"Ask"') ? { Ask: { ask_user: 'Which team?' } } : {}) } },
    ...over,
  });
}
const problems = (...args: Parameters<typeof flow>): string => {
  try {
    flow(...args);
    return '';
  } catch (err) {
    return (err as Error).message;
  }
};
const FULL = ['START', 'Triage', { billing: 'Money', technical: 'Bugs', unsure: 'Ask', default: 'Front' }];
const EDGES = [FULL, ['Ask', 'Front']];

function desk(config: SyndicateYamlConfig, compile: Record<string, unknown> = {}, signal?: AbortSignal) {
  const echo = (name: string) => new ScriptedModel(name, (req) => answer(`${name}: ${requestTexts(req).at(-1)}`));
  const models = { front: echo('front'), money: echo('money'), bugs: echo('bugs') };
  const sessions = new InProcessSessionService();
  const say = (text: string) =>
    runSyndicateTurn({
      config,
      parts: [{ text }],
      appName: 'app',
      userId: 'u',
      sessionId: 's',
      sessionService: sessions,
      compile: { resolveModel: shimResolver(models), loadDecision: loadFixture, log: () => {}, ...compile },
      trace: false,
      ...(signal ? { signal } : {}),
    });
  const events = async () => (await sessions.get({ appName: 'app', userId: 'u', sessionId: 's' }))!.events;
  return { say, events, models };
}
const seen = (text: string) => JSON.parse(text.slice(text.indexOf(': ') + 2));

// ── A workflow node ──────────────────────────────────────────────────────────

test('a decision node routes on its answer, and the routed agent receives the answers and the message', async () => {
  const posted = provider({ billing: 0.05 });
  const d = desk(flow(EDGES));
  const r = await d.say('the app crashes');
  assert.equal(r.status, 'completed', JSON.stringify(r.error));
  assert.match(r.text, /^bugs: /);
  const got = seen(r.text);
  assert.deepEqual([got.team, got.urgency, got.human, got.route, got.input], ['technical', 2, false, 'technical', 'the app crashes']);
  assert.equal(got.decision.answers.team.probabilities.technical, 0.95);
  assert.deepEqual(posted, [{ key: 'fixture-server-key', input: 'the app crashes' }]);

  const event = (await d.events()).find((e) => e.author === 'Triage' && e.output !== undefined)!;
  assert.equal((event.output as any).input, 'the app crashes');
  const response = event.content!.parts!.find((p) => p.functionResponse)!.functionResponse!;
  assert.equal(response.name, 'decide');
  assert.equal((response.response as any).route, 'technical');
  assert.ok(!('input' in (response.response as object)), 'the message is not evidence a guard may read');
});

test('an unsure answer takes the unsure route, asks, and the person’s reply carries the message on', async () => {
  const posted = provider({ billing: 0.55 });
  const d = desk(flow(EDGES));
  const first = await d.say('hm');
  assert.equal(first.status, 'input-required', JSON.stringify(first.error));
  const second = await d.say('billing please');
  assert.equal(second.status, 'completed', JSON.stringify(second.error));
  const got = seen(second.text);
  assert.equal(got.reply, 'billing please');
  assert.equal(got.input.input, 'hm');
  assert.equal(got.input.route, 'unsure');
  assert.equal(posted.length, 1, 'the resume does not decide again');
});

test('with no unsure route, an unsure answer takes the default', async () => {
  provider({ billing: 0.55 });
  const r = await desk(flow([['START', 'Triage', { billing: 'Money', default: 'Front' }]])).say('hm');
  assert.match(r.text, /^front: /);
});

test('a yes/no question routes on true and false, a score on its level', async () => {
  provider({ human: 0.95 });
  const yes = await desk(flow([['START', 'Triage', { true: 'Front', false: 'Money', unsure: 'Bugs' }]], { route_key: 'human' })).say('x');
  assert.match(yes.text, /^front: /);
  provider({ human: 0.02 });
  const no = await desk(flow([['START', 'Triage', { true: 'Front', false: 'Money', unsure: 'Bugs' }]], { route_key: 'human' })).say('x');
  assert.match(no.text, /^money: /);
  provider({ urgency: [0.1, 0.8, 0.1] });
  const level = await desk(flow([['START', 'Triage', { 0: 'Front', 1: 'Bugs', default: 'Money' }]], { route_key: 'urgency' })).say('x');
  assert.match(level.text, /^bugs: /);
});

test('a decision after an agent decides on that agent’s output; without a route_key it is one step of a chain', async () => {
  const posted = provider({});
  const r = await desk(flow([['START', 'Front', 'Triage', 'Money']], { route_key: undefined })).say('hello');
  assert.equal(r.status, 'completed', JSON.stringify(r.error));
  assert.equal(posted[0]!.input, 'front: hello');
  assert.equal(seen(r.text).input, 'front: hello');
  assert.ok(!('route' in seen(r.text)));
});

test('schema: a map after a decision needs route_key, and an unsure or default route', () => {
  assert.match(problems([['START', 'Triage', { billing: 'Money', default: 'Front' }]], { route_key: undefined }), /'Triage' is a decision; set route_key/);
  assert.match(problems([['START', 'Triage', { billing: 'Money', technical: 'Bugs' }]]), /needs an unsure or a default route/);
  assert.match(problems([FULL], { tool: 'x' }), /exactly one of .*decision/);
});

test('a missing file, an unknown question and routes the question cannot give stop the turn before any call', async () => {
  const posted = provider({});
  const failure = async (config: SyndicateYamlConfig) => {
    const d = desk(config);
    const message = await d.say('x').then((r) => `${r.status} ${r.error?.message}`, (err: Error) => err.message);
    assert.equal(d.models.front.calls + d.models.money.calls + d.models.bugs.calls, 0);
    return message;
  };
  assert.match(await failure(flow([FULL], { decision: 'decisions/gone.yaml' })), /workflow\.nodes\.Triage\.decision — decisions\/gone\.yaml not found/);
  assert.match(await failure(flow([FULL], { route_key: 'dept' })), /has no question 'dept' \(it asks: team, urgency, human\)/);
  assert.match(await failure(flow([['START', 'Triage', { biling: 'Money', default: 'Front' }]])), /'biling' is not an answer to 'team'/);
  assert.match(await failure(flow([['START', 'Triage', { billing: 'Money', unsure: 'Front' }]])), /no route for 'technical'; add it or a default/);
  assert.match(await failure(flow([['START', 'Triage', { '3': 'Money', default: 'Front' }]], { route_key: 'urgency' })), /'3' is not an answer/);
  assert.equal(posted.length, 0);
});

test('an option written as a number with leading zeros is refused as a route', async () => {
  const codes = validateDecisionConfig({ ...TRIAGE, questions: { team: { type: 'choice', ask: '?', options: { '007': 'Spies.', '100': 'Rest.' } } } });
  const message = await desk(flow([['START', 'Triage', { '007': 'Money', default: 'Front' }]]), { loadDecision: () => codes }).say('x').then((r) => r.error?.message, (e: Error) => e.message);
  assert.match(message!, /'007' would be read as a number in a route/);
});

test('an agent’s JSON with a parts list is decided on whole, not read as a message', async () => {
  const posted = provider({});
  const json = '{"parts":[{"sku":"A1"}]}';
  const cfg = flow([['START', 'Front', 'Triage', 'Money']], { route_key: undefined }, { orchestrator: { ...agent('Front'), output: { schema: { type: 'object', properties: { parts: { type: 'array', items: { type: 'object' } } } } } } });
  const r = await desk(cfg, { resolveModel: shimResolver({ front: new ScriptedModel('front', () => answer(json)), money: new ScriptedModel('money', () => answer('ok')), bugs: new ScriptedModel('bugs', () => answer('ok')) }) }).say('x');
  assert.equal(r.status, 'completed', JSON.stringify(r.error));
  assert.equal(posted[0]!.input, json);
});

test('a failed decision fails the walk with the provider’s message; retry runs it again', async () => {
  provider(400);
  const failed = await desk(flow(EDGES)).say('x');
  assert.equal(failed.status, 'failed');
  assert.match(JSON.stringify(failed.error), /Gemini returned 400 for gemini-decision-2/);
  const posted = provider(500, {});
  const retried = await desk(flow(EDGES, { retry: { max_attempts: 2, initial_delay: 0.01, jitter: 0 } })).say('x');
  assert.equal(retried.status, 'completed', JSON.stringify(retried.error));
  assert.equal(posted.length, 2);
});

test('a timeout and a cancelled turn stop a decision that is still waiting', async () => {
  let aborted = 0;
  const hang = () => {
    globalThis.fetch = ((_url: unknown, init: any) => new Promise((_, reject) => init.signal.addEventListener('abort', () => (aborted++, reject(init.signal.reason))))) as typeof fetch;
  };
  hang();
  const slow = await desk(flow(EDGES, { timeout: 0.05 })).say('x');
  assert.equal(slow.status, 'failed');
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  const r = await desk(flow(EDGES), {}, stop.signal).say('x');
  assert.notEqual(r.status, 'completed');
  assert.equal(aborted, 2);
});

test('a caller’s own key reaches the decision', async () => {
  const posted = provider({});
  await desk(flow(EDGES), { decisionKey: (model: string) => (model === 'gemini-decision-2' ? 'fixture-caller-key' : undefined) }).say('x');
  assert.equal(posted[0]!.key, 'fixture-caller-key');
});

// ── A script ─────────────────────────────────────────────────────────────────

const scripted = (source: string, over: Record<string, unknown> = {}) =>
  validateSyndicateConfig({ syndicate_name: 'Desk', memory_system: 'internal-only', script: { source, decisions: ['decisions/triage.yaml'], ...over }, orchestrator: agent('Front'), subagents: [agent('Money')] });

test('script: decide() returns the answers, refuses an unlisted file, and throws a failure with its code', async () => {
  provider({ billing: 0.6 }, 400);
  const r = await desk(
    scripted(`export default async ({ decide, message }) => {
      const v = await decide('decisions/triage.yaml', message);
      const out = { team: v.team, unsure: v.decision.unsure, route: 'route' in v };
      try { await decide('decisions/other.yaml', message) } catch (e) { out.unlisted = e.message }
      try { await decide('decisions/triage.yaml', { a: 1 }) } catch (e) { out.name = e.name; out.failed = e.message }
      return out;
    }`),
  ).say('x');
  assert.equal(r.status, 'completed', JSON.stringify(r.error));
  const out = JSON.parse(r.text);
  assert.deepEqual([out.team, out.unsure, out.route, out.name], ['billing', ['team'], false, 'DecisionError']);
  assert.match(out.unlisted, /not in script\.decisions/);
  assert.match(out.failed, /decisions\/triage\.yaml failed \[DECISION_/);
});

test('script: a resumed run replays a decision from its journal', async () => {
  const posted = provider({});
  const d = desk(scripted(`export default async ({ decide, askUser, message }) => {
    const v = await decide('decisions/triage.yaml', message);
    const a = await askUser('ok', 'Send to ' + v.team + '?');
    return v.team + ' ' + v.urgency + ' ' + a.reply;
  };`));
  assert.equal((await d.say('x')).status, 'input-required');
  const r = await d.say('yes');
  assert.equal(r.text, 'billing 2 yes', JSON.stringify(r.error));
  assert.equal(posted.length, 1);
});

test('script: a caller’s own key reaches decide()', async () => {
  const posted = provider({});
  await desk(scripted(`export default async ({ decide }) => (await decide('decisions/triage.yaml', 'x')).team;`), { decisionKey: () => 'fixture-caller-key' }).say('x');
  assert.equal(posted[0]!.key, 'fixture-caller-key');
});

test('script: a decision that does not load fails the turn before the script runs', async () => {
  const r = await desk(scripted('export default async () => "ran";', { decisions: ['decisions/gone.yaml'] })).say('x');
  assert.equal(r.status, 'failed');
  assert.equal(r.error!.code, 'SCRIPT_DECISION_INVALID');
});

// ── Files: publishing, provenance, validate, init, doctor ────────────────────

function project() {
  const dir = mkdtempSync(path.join(tmpdir(), 'melch-decision-flow-'));
  mkdirSync(path.join(dir, 'decisions'));
  const write = (file: string, value: unknown) => writeFileSync(path.join(dir, file), JSON.stringify(value));
  write('decisions/triage.yaml', TRIAGE);
  const child = { syndicate_name: 'Desk', memory_system: 'internal-only', orchestrator: agent('Front'), subagents: [agent('Money'), agent('Bugs')], workflow: { edges: EDGES, nodes: { Triage: { decision: 'decisions/triage.yaml', route_key: 'team' }, Ask: { ask_user: '?' } } } };
  write('desk.yaml', child);
  write('parent.yaml', { syndicate_name: 'Parent', memory_system: 'internal-only', orchestrator: agent('Boss'), subagents: [{ name: 'Desk', description: 'Desk.', yaml_reference: 'desk.yaml' }] });
  return { dir, write };
}

test('publishing stores the decisions of a syndicate and its nested ones, and they load from there only', async () => {
  const { dir, write } = project();
  const published: any[] = [];
  const client = { rpc: async (_: string, args: any) => (published.push(args.p_config), { data: 1, error: null }), from: () => ({}) };
  await publishAgent(client as any, 'parent', loadSyndicate('parent.yaml', { agentsDir: dir }), { agentsDir: dir });
  assert.deepEqual(Object.keys(published[0].bundled_decisions), ['decisions/triage.yaml']);

  // The file changes afterwards; the published version does not, and its nested graph decides by it.
  const stored = validateSyndicateConfig(JSON.parse(JSON.stringify(published[0])));
  write('decisions/triage.yaml', { ...TRIAGE, decision_name: 'Changed' });
  const load = decisionLoader(stored);
  assert.equal(load('decisions/triage.yaml').decision_name, 'Triage');
  assert.throws(() => load('decisions/other.yaml'), /not in this definition's bundle/);
  assert.throws(() => decisionLoader({ bundled_references: {} })('decisions/triage.yaml'), /not in this definition's bundle/);

  await assert.rejects(publishAgent(client as any, 'x', { ...published[0], bundled_decisions: { 'decisions/triage.yaml': { model: 'x' } } }), /bundled:decisions\/triage\.yaml/);
  assert.equal(bundleDecisions({ subagents: [] }), undefined);

  // Wiring that could not run is refused before it is stored.
  const base = loadSyndicate('desk.yaml', { agentsDir: dir }) as any;
  const publish = (change: (c: any) => void) => {
    const c = structuredClone(base);
    change(c);
    return publishAgent(client as any, 'desk', c, { agentsDir: dir });
  };
  const stores = published.length;
  await assert.rejects(publish((c) => (c.workflow.nodes.Triage.route_key = 'gone')), /has no question 'gone'/);
  await assert.rejects(publish((c) => (c.workflow.edges[0][2] = { biling: 'Money', technical: 'Bugs', unsure: 'Ask', default: 'Front' })), /'biling' is not an answer/);
  await assert.rejects(publish((c) => (c.bundled_decisions = {})), /not in this definition's bundle/);
  assert.equal(published.length, stores);

  // A turn on the stored parent runs its nested graph on the stored decision, though the file is now broken.
  write('decisions/triage.yaml', { nothing: true });
  const posted = provider({});
  let calls = 0;
  const boss = new ScriptedModel('boss', (req) => (calls++ ? answer(String(lastToolResult(req))) : toolCall('Desk', { request: 'charged twice' })));
  const d = desk(stored, { loadDecision: undefined, resolveModel: shimResolver({ boss, money: new ScriptedModel('money', () => answer('refund desk')), front: boss, bugs: boss }) });
  const turn = await d.say('go');
  assert.equal(turn.status, 'completed', JSON.stringify(turn.error));
  assert.equal(posted.length, 1);
});

test('publishing fills a nested syndicate’s variables in its decision reference', () => {
  const { dir } = project();
  const nested = { ...JSON.parse(readFileSync(path.join(dir, 'desk.yaml'), 'utf8')), variables: { which: 'triage' } };
  nested.workflow.nodes.Triage.decision = 'decisions/{{which}}.yaml';
  assert.deepEqual(Object.keys(bundleDecisions({}, { 'desk.yaml': nested }, { agentsDir: dir })!), ['decisions/triage.yaml']);
});

test('over A2A a caller’s own key pays for a decision, with a custom resolveModel too', async () => {
  const { dir } = project();
  const saved = process.env.MELCHIZEDEK_AGENTS_DIR;
  process.env.MELCHIZEDEK_AGENTS_DIR = dir;
  const secret = 'fixture-secret-0123456789abcdef0123456789'; // gitleaks:allow (test fixture)
  const built = await createA2AApp({ defaultSyndicate: 'desk.yaml', serverSecret: secret, keyMode: 'byok', resolveModel: () => new ScriptedModel('any', () => answer('ok')) as any, log: () => {}, warn: () => {} });
  const server = await new Promise<any>((resolve) => { const s = built.app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const posted = provider({});
    const ask = async (prov: string) => {
      const res = await realFetch(`http://127.0.0.1:${server.address().port}/desk/a2a/jsonrpc`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}`, 'X-API-Key': 'fixture-caller-key', 'X-Provider': prov, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { kind: 'message', messageId: `m-${prov}`, role: 'user', parts: [{ kind: 'text', text: 'hi' }] } } }),
      });
      assert.equal(((await res.json()) as any).result?.status?.state, 'completed');
      return posted.at(-1)!.key;
    };
    assert.equal(await ask('gemini'), 'fixture-caller-key');
    assert.equal(await ask('openai'), 'fixture-server-key', 'a key never reaches another provider');
  } finally {
    server.close();
    if (saved === undefined) delete process.env.MELCHIZEDEK_AGENTS_DIR;
    else process.env.MELCHIZEDEK_AGENTS_DIR = saved;
  }
});

test('a decision’s text is not interpolated by the syndicate’s variables', () => {
  const config = { syndicate_name: 'D', variables: { who: 'us' }, orchestrator: { ...agent('Front'), instruction: '{{who}}' }, bundled_decisions: { 'decisions/t.yaml': { ...TRIAGE, context: 'Keep {{who}}.' } } };
  const { dir, write } = project();
  write('bundled.yaml', config);
  assert.equal(loadSyndicate('bundled.yaml', { agentsDir: dir }).bundled_decisions!['decisions/t.yaml']!.context, 'Keep {{who}}.');
});

test('the config digest follows the decision’s content', () => {
  const { dir } = project();
  const parent = loadSyndicate('parent.yaml', { agentsDir: dir });
  const nested = () => loadSyndicate('desk.yaml', { agentsDir: dir });
  const digest = (name: string) => configDigest(parent, nested, () => validateDecisionConfig({ ...TRIAGE, decision_name: name }));
  assert.equal(digest('A'), digest('A'));
  assert.notEqual(digest('A'), digest('B'));
  assert.equal(typeof configDigest(parent, nestedLoader(parent)), 'string');
});

test('MELCHIZEDEK_AGENT_YAML must carry the decisions it names', () => {
  const desk = readFileSync(path.join(project().dir, 'desk.yaml'), 'utf8');
  const b64 = (text: string) => Buffer.from(text).toString('base64');
  assert.throws(() => envSyndicate({ MELCHIZEDEK_AGENT_YAML: b64(desk) } as any), /decision files it does not carry: decisions\/triage\.yaml/);
  const carried = JSON.stringify({ ...JSON.parse(desk), bundled_decisions: { 'decisions/triage.yaml': TRIAGE } });
  assert.ok(envSyndicate({ MELCHIZEDEK_AGENT_YAML: b64(carried) } as any));
});

test('validate, describe and the doctor follow the decisions a syndicate names', () => {
  const { dir, write } = project();
  assert.deepEqual(validateAgentFile('parent.yaml', dir).problems, []);
  assert.ok(describeAgentFile('desk.yaml', dir).env.includes('GOOGLE_GENAI_API_KEY'));
  const report = runDoctor({ agentsDir: dir });
  assert.deepEqual(report.decisions.map((d) => [d.file, d.model, d.report?.funded]), [['decisions/triage.yaml', 'gemini-decision-2', true]]);
  assert.ok(report.syndicates.find((s) => s.file === 'desk.yaml')!.rows.some((r) => r.role === 'decision'));
  assert.match(renderDoctor(report), /decisions\/triage\.yaml/);
  process.env.GEMINI_PLATFORM = 'vertex';
  try {
    const vertex = runDoctor({ agentsDir: dir });
    assert.equal(vertex.decisions[0]!.report!.funded, false, 'a run would refuse it');
    assert.match(renderDoctor(vertex), /not served on Vertex AI/);
  } finally {
    delete process.env.GEMINI_PLATFORM;
  }

  write('decisions/triage.yaml', { ...TRIAGE, questions: { other: { type: 'yes_no', ask: '?' } } });
  assert.match(validateAgentFile('parent.yaml', dir).problems.join('\n'), /desk\.yaml\) › workflow\.nodes\.Triage\.route_key — .*no question 'team'/);
  assert.equal(runDoctor({ agentsDir: dir }).syndicates.find((s) => s.file === 'desk.yaml')!.verdict.state, 'blocked');
});

test('init copies the decision files a shipped syndicate names, unchanged by --provider', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'melch-init-decision-'));
  const r = initProject({ template: 'support_desk', cwd, provider: 'anthropic' } as any);
  const copied = path.join('config', 'agents', 'decisions', 'support_triage.yaml');
  assert.ok(r.written.includes(copied));
  assert.ok(existsSync(path.join(cwd, copied)));
  assert.equal(readFileSync(path.join(cwd, copied), 'utf8'), readFileSync(path.join(ROOT, 'config/agents/examples/decisions/support_triage.yaml'), 'utf8'));
  assert.deepEqual(validateAgentFile('support_desk.yaml', path.join(cwd, 'config', 'agents')).problems, []);
});
