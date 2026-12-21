/**
 * tests/decisions.test.ts — decision files (lib/decisions/): the shape and
 * its refusals, where a file may live, each provider's request and answer,
 * unsure, the failures, the ledger's span, and that a Gemini Decision model
 * is refused as an agent. Offline: fetch is stubbed.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DecisionError, decisionHash, decisionProvider, isDecisionFile, loadDecision, runDecision, validateDecisionConfig } from '../lib/decisions/index.ts';
import type { DecisionConfig } from '../lib/decisions/index.ts';
import { onSpanEnd } from '../lib/observability/tracer.ts';
import { createTurnControl, runWithTurnControl } from '../lib/runtime/turnControl.ts';
import { validateSyndicateConfig } from '../lib/syndicateSchema.ts';

process.env.OTEL_CONSOLE_SPANS = 'false';

const ENV_KEYS = ['TYPESAFE_API_KEY', 'TYPESAFE_BASE_URL', 'MODEL_GATEWAY', 'MODEL_GATEWAY_API_KEY', 'MODEL_GATEWAY_BASE_URL', 'MODEL_GATEWAY_MODEL_MAP', 'MODEL_GATEWAY_PREFER', 'MODEL_GATEWAY_EXCEPT', 'MODEL_RETRY_MAX_ATTEMPTS', 'GOOGLE_GENAI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'GEMINI_PLATFORM', 'GOOGLE_GENAI_USE_VERTEXAI'];
const KEY = 'fixture-decision-0123456789abcdef'; // gitleaks:allow (test fixture)

async function withEnv<T>(vars: Record<string, string>, fn: () => T | Promise<T>): Promise<T> {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, { MODEL_RETRY_MAX_ATTEMPTS: '1', ...vars });
  try {
    return await fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

type Posted = { url: string; headers: Record<string, string>; body: any };

async function withFetch<T>(reply: () => Response, fn: () => Promise<T>): Promise<{ posted: Posted[]; result: T }> {
  const original = globalThis.fetch;
  const posted: Posted[] = [];
  globalThis.fetch = (async (input: any, init: any) => {
    posted.push({ url: String(input), headers: { ...init?.headers }, body: JSON.parse(init.body) });
    return reply();
  }) as any;
  try {
    return { posted, result: await fn() };
  } finally {
    globalThis.fetch = original;
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const raw = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  decision_name: 'Triage',
  model: 'gemini-decision-2',
  context: 'Messages from customers.',
  questions: {
    department: { type: 'choice', ask: 'Which team?', options: { billing: 'Money.', technical: 'Bugs.' }, min_confidence: 0.7 },
    urgency: { type: 'score', ask: 'How soon?', levels: ['later', 'today', 'now'] },
    needs_human: { type: 'yes_no', ask: 'Must a person read it?', yes: 'Legal.', no: 'Routine.', min_confidence: 0.8 },
  },
  ...over,
});
const config = (over: Record<string, unknown> = {}): DecisionConfig => validateDecisionConfig(raw(over));

const ANSWERS = {
  department: { type: 'choice', choice: 'technical', confidence: 0.91, probabilities: { billing: 0.09, technical: 0.91 } },
  urgency: { type: 'score', score: 1.8, confidence: 0.85, probabilities: { '0': 0.05, '1': 0.1, '2': 0.85 } },
  needs_human: { type: 'noul', noul: 0.3 },
};
const geminiReply = () => json({ answers: ANSWERS, usage: { total_input_tokens: 240, total_output_tokens: 0 } });
const systemOneReply = () => json({ model: 'x', answers: ANSWERS, usage: { input_tokens: 240, output_tokens: 0 } });

const failsWith = (code: string, message?: RegExp) => (err: unknown) => {
  assert.ok(err instanceof DecisionError, String(err));
  assert.equal(err.code, code);
  if (message) assert.match(err.message, message);
  assert.ok(!err.message.includes(KEY), 'a message never carries a key');
  return true;
};

test('decisionProvider names the two providers and nothing else', () => {
  assert.equal(decisionProvider('jev-latest'), 'typesafe');
  assert.equal(decisionProvider('gemini-decision-2'), 'gemini');
  assert.equal(decisionProvider('gemini-3.5-flash'), null);
});

test('a decision file is checked: every problem is named by its key path', () => {
  const bad: Array<[Record<string, unknown>, RegExp]> = [
    [{ model: 'claude-sonnet-4-6' }, /model — is not a decision model/],
    [{ extra: 1 }, /extra/],
    [{ questions: {} }, /questions — takes 1 to 100/],
    [{ questions: { route: { type: 'yes_no', ask: 'x' } } }, /questions\.route — a question may not be named/],
    [{ questions: { a: { type: 'yes_no', ask: 'x', yes: 'y' } } }, /questions\.a — describe both/],
    [{ questions: { a: { type: 'choice', ask: 'x', options: { one: '' } } } }, /questions\.a\.options — takes 2 to 255/],
    [{ questions: { a: { type: 'choice', ask: 'x', options: { one: '', unsure: '' } } } }, /questions\.a\.options\.unsure — an option may not be named/],
    [{ questions: { a: { type: 'score', ask: 'x', levels: ['only'] } } }, /questions\.a\.levels/],
    [{ questions: { a: { type: 'yes_no', ask: 'x', min_confidence: 2 } } }, /questions\.a\.min_confidence/],
  ];
  for (const [over, message] of bad) assert.throws(() => config(over), failsWith('DECISION_BAD_FILE', message));
  assert.ok(isDecisionFile(raw()));
  assert.ok(!isDecisionFile({ syndicate_name: 'x' }) && !isDecisionFile(null) && !isDecisionFile([]));
});

test('the shipped example loads by the name its header gives', () => {
  assert.equal(loadDecision('decisions/support_triage.yaml').model, 'gemini-decision-2');
  // The syndicate suites skip this folder, so everything shipped in it is a decision.
  const dir = path.join(process.cwd(), 'config', 'agents', 'examples', 'decisions');
  for (const f of fs.readdirSync(dir)) loadDecision(`decisions/${f}`);
});

test('a decision loads only from decisions/, and never from outside the agents folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'decisions-'));
  try {
    const agentsDir = path.join(root, 'agents');
    fs.mkdirSync(path.join(agentsDir, 'decisions', 'support'), { recursive: true });
    const yaml = JSON.stringify(raw());
    for (const f of ['agents/triage.yaml', 'agents/decisions/support/triage.yaml', 'outside.yaml']) fs.writeFileSync(path.join(root, f), yaml);
    assert.equal(loadDecision('decisions/support/triage.yaml', { agentsDir }).decision_name, 'Triage');
    assert.throws(() => loadDecision('triage.yaml', { agentsDir }), failsWith('DECISION_BAD_FILE', /lives in the decisions\/ folder/));
    assert.throws(() => loadDecision('../outside.yaml', { agentsDir }), failsWith('DECISION_BAD_FILE', /outside the agents directory/));
    assert.throws(() => loadDecision('decisions/none.yaml', { agentsDir }), failsWith('DECISION_BAD_FILE', /could not be read/));
    fs.writeFileSync(path.join(agentsDir, 'decisions', 'broken.yaml'), 'a: [');
    assert.throws(() => loadDecision('decisions/broken.yaml', { agentsDir }), failsWith('DECISION_BAD_FILE', /could not be read/));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Gemini direct: its own request, and typed answers with what is unsure', async () => {
  const { posted, result } = await withEnv({ GOOGLE_GENAI_API_KEY: KEY }, () => withFetch(geminiReply, () => runDecision(config(), 'The export fails.')));
  assert.equal(posted[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/decisions');
  assert.equal(posted[0]!.headers['x-goog-api-key'], KEY);
  assert.deepEqual(posted[0]!.body, {
    model: 'gemini-decision-2',
    input: 'Messages from customers.\n\nThe export fails.',
    questions: {
      department: { type: 'choice', instructions: 'Which team?', criteria: { billing: 'Money.', technical: 'Bugs.' } },
      urgency: { type: 'score', instructions: 'How soon?', criteria: ['later', 'today', 'now'] },
      needs_human: { type: 'noul', instructions: 'Must a person read it?', criteria: { true_description: 'Legal.', false_description: 'Routine.' } },
    },
  });
  const { latencyMs, ...rest } = result;
  assert.ok(latencyMs >= 0);
  assert.deepEqual(rest, {
    decision: 'Triage',
    model: 'gemini-decision-2',
    answers: {
      department: { type: 'choice', value: 'technical', confidence: 0.91, probabilities: { billing: 0.09, technical: 0.91 }, unsure: false },
      urgency: { type: 'score', value: 2, confidence: 0.85, probabilities: { '0': 0.05, '1': 0.1, '2': 0.85 }, mean: 1.8, unsure: false },
      needs_human: { type: 'yes_no', value: false, confidence: 0.7, probabilities: { true: 0.3, false: 0.7 }, unsure: true },
    },
    unsure: ['needs_human'],
    usage: { inputTokens: 240, outputTokens: 0 },
    transport: 'direct',
  });
});

test('Jev direct: the same file and the same answers over System One', async () => {
  const { posted, result } = await withEnv({ TYPESAFE_API_KEY: KEY }, () => withFetch(systemOneReply, () => runDecision(config({ model: 'jev-latest' }), { subject: 'Export' })));
  assert.equal(posted[0]!.url, 'https://api.typesafe.ai/v1/systemone');
  assert.equal(posted[0]!.body.state, 'Messages from customers.\n\n{"subject":"Export"}');
  assert.deepEqual(posted[0]!.body.questions.needs_human.criteria, { true: 'Legal.', false: 'Routine.' });
  assert.equal(result.answers.department!.value, 'technical');
  assert.deepEqual(result.unsure, ['needs_human']);
});

test('a gateway serves either model on its System One route, under its own id', async () => {
  const cases: Array<[string, string, string, string]> = [
    ['vercel', 'gemini-decision-2', 'google/gemini-decision-2', 'https://ai-gateway.vercel.sh/typesafe/v1/systemone'],
    ['vercel', 'jev-latest', 'typesafe-ai/jev', 'https://ai-gateway.vercel.sh/typesafe/v1/systemone'],
    ['openrouter', 'gemini-decision-2', 'google/gemini-decision-2', 'https://openrouter.ai/api/v1/systemone'],
  ];
  for (const [gateway, model, wire, url] of cases) {
    const { posted, result } = await withEnv({ MODEL_GATEWAY: gateway, MODEL_GATEWAY_API_KEY: KEY }, () => withFetch(systemOneReply, () => runDecision(config({ model }), 'x')));
    assert.equal(posted[0]!.url, url);
    assert.equal(posted[0]!.body.model, wire);
    assert.equal(result.transport, `gateway:${gateway}`);
  }
});

test('refused before any request: no key, Vertex, an empty input', async () => {
  const none = (env: Record<string, string>, over: Record<string, unknown>, input: string, check: (e: unknown) => boolean) =>
    withEnv(env, async () => {
      const { posted } = await withFetch(geminiReply, () => assert.rejects(runDecision(config(over), input), check));
      assert.equal(posted.length, 0);
    });
  await none({}, {}, 'x', failsWith('DECISION_MISSING_KEY', /GOOGLE_GENAI_API_KEY/));
  await none({}, { model: 'jev-latest' }, 'x', failsWith('DECISION_MISSING_KEY', /TYPESAFE_API_KEY/));
  for (const [name, value] of [['GEMINI_PLATFORM', 'VERTEX'], ['GOOGLE_GENAI_USE_VERTEXAI', 'true']] as const) await none({ [name]: value, GOOGLE_GENAI_API_KEY: KEY }, {}, 'x', failsWith('DECISION_MISSING_KEY', /Vertex AI is selected/));
  await none({ GOOGLE_GENAI_API_KEY: KEY }, {}, '  ', failsWith('DECISION_EMPTY_INPUT'));
});

test('a caller key is direct, a preferred gateway wins over a direct key, and the model map wins over the id', async () => {
  const gateway = { MODEL_GATEWAY: 'vercel', MODEL_GATEWAY_API_KEY: KEY };
  const byok = await withEnv(gateway, () => withFetch(geminiReply, () => runDecision(config(), 'x', { apiKey: 'fixture-caller' })));
  assert.equal(byok.posted[0]!.headers['x-goog-api-key'], 'fixture-caller');
  assert.equal(byok.result.transport, 'direct');
  const preferred = await withEnv({ ...gateway, GOOGLE_GENAI_API_KEY: 'fixture-direct', MODEL_GATEWAY_PREFER: 'gateway', MODEL_GATEWAY_MODEL_MAP: 'gemini-decision-2=acme/decide' }, () => withFetch(systemOneReply, () => runDecision(config(), 'x')));
  assert.equal(preferred.result.transport, 'gateway:vercel');
  assert.equal(preferred.posted[0]!.body.model, 'acme/decide');
});

test('no provider error carries a key: echoed on any route, padded, or malformed', async () => {
  const echo = () => json({ error: { message: `bad key ${KEY}` } }, 401);
  const run = (env: Record<string, string>, model: string, apiKey?: string) => withEnv(env, () => withFetch(echo, () => assert.rejects(runDecision(config({ model }), 'x', apiKey ? { apiKey } : {}), failsWith('DECISION_HTTP_ERROR', /\[key\]/))));
  await run({ TYPESAFE_API_KEY: KEY }, 'jev-latest');
  await run({ MODEL_GATEWAY: 'vercel', MODEL_GATEWAY_API_KEY: KEY }, 'gemini-decision-2');
  await run({}, 'gemini-decision-2', `${KEY}\n`);
  // The real fetch quotes a malformed header value; it refuses before any request.
  const malformed = `${KEY}\nrest`;
  await withEnv({}, () => assert.rejects(runDecision(config(), 'x', { apiKey: malformed }), failsWith('DECISION_UNREACHABLE')));
});

test('a turn refuses a call past its limit, and its cancel stops one in flight', async () => {
  await withEnv({ GOOGLE_GENAI_API_KEY: KEY }, async () => {
    const limited = createTurnControl({ maxLlmCalls: 1 });
    const { posted } = await withFetch(geminiReply, () => runWithTurnControl(limited, async () => {
      await runDecision(config(), 'x');
      await assert.rejects(runDecision(config(), 'x'), failsWith('DECISION_REFUSED', /limit of 1/));
    }));
    assert.equal(posted.length, 1);
    limited.dispose();

    const original = globalThis.fetch;
    const hang = ((_: any, init: any) => new Promise((_ok, fail) => init.signal.addEventListener('abort', () => fail(init.signal.reason)))) as any;
    globalThis.fetch = hang;
    const cancelled = createTurnControl();
    const caller = new AbortController();
    try {
      setTimeout(() => cancelled.stop('canceled'), 10);
      await assert.rejects(runWithTurnControl(cancelled, () => runDecision(config(), 'x', { signal: caller.signal })), failsWith('DECISION_CANCELLED'));
    } finally {
      globalThis.fetch = original;
      cancelled.dispose();
    }
  });
});

test('probabilities outside the question are ignored, and a mean outside its levels is refused', async () => {
  const run = (answers: object) => withEnv({ GOOGLE_GENAI_API_KEY: KEY }, async () => (await withFetch(() => json({ answers: { ...ANSWERS, ...answers } }), () => runDecision(config(), 'x'))).result);
  const got = await run({ department: { type: 'choice', choice: 'billing', confidence: 0.9, probabilities: { billing: 0.9, technical: 5, other: 0.1 } } });
  assert.deepEqual(got.answers.department!.probabilities, { billing: 0.9 });
  await assert.rejects(run({ urgency: { type: 'score', score: 99, confidence: 1, probabilities: {} } }), failsWith('DECISION_BAD_ANSWER', /"urgency"/));
});

test('failures: a blocked input, a status, an answer that does not fit its question', async () => {
  const run = (reply: () => Response, check: (e: unknown) => boolean) => withEnv({ GOOGLE_GENAI_API_KEY: KEY }, () => withFetch(reply, () => assert.rejects(runDecision(config(), 'x'), check)));
  await run(() => json({ error: { code: 'safety', message: 'Blocked.' } }, 400), failsWith('DECISION_BLOCKED', /safety/));
  await run(() => json({ error: { code: 'invalid_request', message: `bad key ${KEY}` } }, 400), failsWith('DECISION_HTTP_ERROR', /\[key\]/));
  await run(() => json({ error: { message: 'busy' } }, 503), (e) => failsWith('DECISION_HTTP_ERROR')(e) && (e as DecisionError).retryable);
  await run(() => new Response('<html>'), failsWith('DECISION_BAD_ANSWER'));
  for (const wrong of [undefined, { type: 'choice', choice: 'sales', confidence: 1 }, { type: 'noul', noul: 1 }]) {
    await run(() => json({ answers: { ...ANSWERS, department: wrong } }), failsWith('DECISION_BAD_ANSWER', /"department"/));
  }
});

test('the span names the decision and counts its tokens, and holds neither the input nor the answers', async () => {
  const spans: any[] = [];
  const stop = onSpanEnd((span) => spans.push(span));
  await withEnv({ GOOGLE_GENAI_API_KEY: KEY }, () => withFetch(geminiReply, () => runDecision(config(), 'A private sentence.')));
  stop();
  const span = spans.find((s) => s.attributes['decision.name'] === 'Triage');
  assert.ok(span, 'a span names the decision');
  assert.equal(span.attributes['decision.hash'], decisionHash(config()));
  assert.equal(span.attributes['llm.transport'], 'direct');
  assert.equal(span.attributes['gen_ai.usage.input_tokens'], 240);
  const all = JSON.stringify([span.attributes, span.events]);
  assert.ok(!all.includes('A private sentence') && !all.includes('0.91'));
});

test('a Gemini Decision model is refused as an agent, a fallback and a script model', () => {
  const agent = { name: 'Lead', model: 'gemini-3.5-flash-lite', instruction: 'Lead.' };
  const base = (over: object) => ({ syndicate_name: 'T', memory_system: 'internal-only', orchestrator: { ...agent }, subagents: [], ...over });
  const refused = /gemini-decision-2 is a decision model, not an agent's/;
  assert.throws(() => validateSyndicateConfig(base({ orchestrator: { ...agent, model: 'gemini-decision-2' } })), refused);
  assert.throws(() => validateSyndicateConfig(base({ orchestrator: { ...agent, fallback_model: 'gemini-decision-2' } })), refused);
  assert.throws(() => validateSyndicateConfig(base({ subagents: [{ ...agent, name: 'Sub', description: 'd', model: 'gemini-decision-2' }] })), refused);
  assert.throws(() => validateSyndicateConfig(base({ script: { file: 'x.ts', models: ['gemini-decision-2'] } })), refused);
});
