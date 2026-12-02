/**
 * tests/thinkingConfigKey.test.ts — an agent's own `thinkingConfig:`
 * (ADR 0172): Gemini's thinking payload, from the YAML to the wire.
 *
 * The wire cases validate a one-agent syndicate, compile it, build the
 * ModelRequest the loop builds (buildModelRequest) and send it through the
 * engine's GeminiAdapter, asserting `generationConfig.thinkingConfig` in the
 * posted body. The precedence cases build the agent in code, where the
 * loader's refusal does not run.
 *
 * Offline: tests/helpers/capabilityInputs.ts stubs fetch to record the
 * request and answer 400, so no provider is called.
 */

import { test } from 'node:test';
import assert from 'node:assert';

import { compileSubagentSpec, type AgentSpec } from '../lib/compile.ts';
import { compileNative } from '../lib/compileNative.ts';
import { requiredCapabilities } from '../lib/models/capabilities.ts';
import type { ModelAdapter, ModelRequest, ModelResponse } from '../lib/models/contract.ts';
import { FallbackAdapter } from '../lib/models/fallbackAdapter.ts';
import { GeminiAdapter } from '../lib/models/geminiAdapter.ts';
import { buildModelRequest } from '../lib/runtime/native/request.ts';
import { InProcessSessionService } from '../lib/runtime/sessions.ts';
import { SyndicateValidationError, validateSyndicateConfig } from '../lib/syndicateSchema.ts';
import { capture, captureBody } from './helpers/capabilityInputs.ts';

process.env.OTEL_CONSOLE_SPANS = 'false';

const OFFLINE = { resolveModel: (m: string | undefined) => m, onUnknownTool: () => {} };

const NEON = 'gemini-4-neon';
const FLASH_3 = 'gemini-3-flash-preview';

function syndicate(agent: Record<string, unknown>, sub?: Record<string, unknown>): Record<string, unknown> {
  return {
    syndicate_name: 'Thinking',
    orchestrator: { name: 'Agent', model: NEON, instruction: 'Answer.', ...agent },
    ...(sub ? { subagents: [{ name: 'Sub', description: 'A helper.', instruction: 'Help.', ...sub }] } : {}),
  };
}

function problemsOf(raw: unknown): string[] {
  try {
    validateSyndicateConfig(raw, 'config/agents/x.yaml');
  } catch (err) {
    assert.ok(err instanceof SyndicateValidationError, `not a validation error: ${err}`);
    return err.problems;
  }
  return [];
}

function assertProblem(problems: string[], expected: RegExp): void {
  assert.ok(problems.some((p) => expected.test(p)), `expected a problem matching ${expected}, got:\n  ${problems.join('\n  ')}`);
}

/** The ModelRequest the loop builds for an agent, as the compiler and the native agent carry it. */
async function requestOf(agent: Record<string, unknown>): Promise<ModelRequest> {
  const spec: AgentSpec = await compileSubagentSpec({ description: 'An agent.', ...agent } as never, OFFLINE);
  const sessions = new InProcessSessionService();
  const session = await sessions.create({ appName: 'thinking', userId: 'u', sessionId: 's' });
  const built = await buildModelRequest(compileNative(spec), { session, invocationId: 'e-1' });
  return { ...built.request, messages: [{ role: 'user', parts: [{ type: 'text', text: 'hello' }] }] };
}

/** The thinkingConfig Gemini is posted for a validated one-agent YAML. */
async function wire(agent: Record<string, unknown>): Promise<unknown> {
  const config = validateSyndicateConfig(syndicate(agent), 'thinking.yaml');
  const req = await requestOf(config.orchestrator as never);
  const body = await captureBody('gemini', () => new GeminiAdapter({ model: req.model }).generate(req));
  return body.generationConfig?.thinkingConfig;
}

/** The same for an agent built in code, which the loader never saw. */
async function wireInCode(agent: Record<string, unknown>): Promise<unknown> {
  const req = await requestOf({ name: 'Agent', instruction: 'Answer.', ...agent });
  const body = await captureBody('gemini', () => new GeminiAdapter({ model: req.model }).generate(req));
  return body.generationConfig?.thinkingConfig;
}

// ── Sent as written ──────────────────────────────────────────────────────────

test('thinkingConfig reaches Gemini as written: no level held at the model\'s ceiling, nothing added', async () => {
  // reasoning: none goes to Gemini 4 as LOW, which has no MINIMAL; the agent's own payload is not re-mapped.
  assert.deepStrictEqual(await wire({ thinkingConfig: { thinkingLevel: 'MINIMAL' } }), { thinkingLevel: 'MINIMAL' });
  assert.deepStrictEqual(await wire({ reasoning: 'none' }), { thinkingLevel: 'LOW' });
  // XHIGH on a model whose top is HIGH, as written.
  assert.deepStrictEqual(await wire({ model: FLASH_3, thinkingConfig: { thinkingLevel: 'XHIGH' } }), { thinkingLevel: 'XHIGH' });
  // includeThoughts is the author's: reasoning adds it, thinkingConfig does not.
  assert.deepStrictEqual(await wire({ thinkingConfig: { thinkingLevel: 'HIGH' } }), { thinkingLevel: 'HIGH' });
  assert.deepStrictEqual(await wire({ reasoning: 'high' }), { thinkingLevel: 'HIGH', includeThoughts: true });
  assert.deepStrictEqual(await wire({ thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true } }), { thinkingLevel: 'HIGH', includeThoughts: true });
  // The dynamic budget, which reasoning has no word for, and a level and a budget together.
  assert.deepStrictEqual(await wire({ thinkingConfig: { thinkingBudget: -1 } }), { thinkingBudget: -1 });
  assert.deepStrictEqual(await wire({ model: 'gemini-2.5-flash', thinkingConfig: { thinkingBudget: 512, includeThoughts: false } }), { thinkingBudget: 512, includeThoughts: false });
});

test('an agent with neither key sends Gemini no thinkingConfig, as before', async () => {
  assert.strictEqual(await wire({}), undefined);
});

// ── The loader ───────────────────────────────────────────────────────────────

test('the loader refuses thinkingConfig beside reasoning, naming both', () => {
  const both = problemsOf(syndicate({ reasoning: 'none', thinkingConfig: { thinkingLevel: 'HIGH' } }));
  assertProblem(both, /orchestrator\.thinkingConfig — cannot be combined with reasoning: .*keep one \(ADR 0172\)/);
  // Agreeing values are refused too: one key per agent.
  assertProblem(problemsOf(syndicate({ reasoning: 'low', thinkingConfig: { thinkingLevel: 'LOW' } })), /orchestrator\.thinkingConfig — cannot be combined with reasoning/);
  // And on a subagent, at its own path.
  assertProblem(
    problemsOf(syndicate({}, { reasoning: 'low', thinkingConfig: { thinkingLevel: 'LOW' } })),
    /subagents\[0\]\.thinkingConfig — cannot be combined with reasoning/,
  );
});

test('the loader refuses thinkingConfig beside its deprecated spelling', () => {
  assertProblem(
    problemsOf(syndicate({ thinkingConfig: { thinkingLevel: 'LOW' }, generateContentConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } })),
    /orchestrator\.thinkingConfig — cannot be combined with generateContentConfig\.thinkingConfig/,
  );
  assertProblem(
    problemsOf(syndicate({ thinkingConfig: { thinkingLevel: 'LOW' }, generateContentConfig: { reasoningEffort: 'high' } })),
    /orchestrator\.thinkingConfig — cannot be combined with generateContentConfig\.reasoningEffort/,
  );
});

test('the loader checks the payload: a misspelt level, an unknown field, an empty block', () => {
  assertProblem(problemsOf(syndicate({ thinkingConfig: { thinkingLevel: 'low' } })), /orchestrator\.thinkingConfig\.thinkingLevel — must be one of MINIMAL \| LOW \| MEDIUM \| HIGH \| XHIGH \(got "low" — did you mean "LOW"\?\)/);
  assertProblem(problemsOf(syndicate({ thinkingConfig: { thinking_level: 'LOW' } })), /orchestrator\.thinkingConfig\.thinking_level — unknown key \(did you mean "thinkingLevel"\?\)/);
  assertProblem(problemsOf(syndicate({ thinkingConfig: { thinkingBudget: -2 } })), /orchestrator\.thinkingConfig\.thinkingBudget/);
  assertProblem(problemsOf(syndicate({ thinkingConfig: {} })), /orchestrator\.thinkingConfig — needs thinkingLevel, thinkingBudget or includeThoughts/);
  // The bare key the YAML never had still fails, with the key that exists.
  assertProblem(problemsOf(syndicate({ thinkingLevel: 'LOW' })), /orchestrator\.thinkingLevel — unknown key/);
});

test('the loader refuses thinkingConfig on a model that is not Gemini\'s, and on an agent that is not inline', () => {
  assertProblem(
    problemsOf(syndicate({ model: 'claude-sonnet-4-6', thinkingConfig: { thinkingBudget: 2048 } })),
    /orchestrator\.thinkingConfig — thinkingConfig is Gemini's payload, and this agent's model \(claude-sonnet-4-6\) is not a Gemini model: write reasoning/,
  );
  // A subagent with no model inherits the orchestrator's.
  assertProblem(
    problemsOf(syndicate({ model: 'gpt-5-mini' }, { thinkingConfig: { thinkingLevel: 'LOW' } })),
    /subagents\[0\]\.thinkingConfig — thinkingConfig is Gemini's payload, and this agent's model \(gpt-5-mini\)/,
  );
  assert.deepStrictEqual(problemsOf(syndicate({ model: 'gpt-5-mini' }, { model: FLASH_3, thinkingConfig: { thinkingLevel: 'LOW' } })), []);
  assertProblem(
    problemsOf(syndicate({}, { a2a_agent_url: 'https://agents.example/a2a', instruction: undefined, thinkingConfig: { thinkingLevel: 'LOW' } })),
    /subagents\[0\]\.thinkingConfig — applies to an inline agent/,
  );
});

// ── Run anyway: the thinking config wins ─────────────────────────────────────

test('a config built in code with both keys runs on thinkingConfig, and reasoning changes nothing', async (t) => {
  const warned: string[] = [];
  t.mock.method(console, 'warn', (m: string) => void warned.push(m));
  // The two pairs reasoningOf would otherwise read as `reasoning`: none beside LOW, and max beside HIGH.
  assert.deepStrictEqual(await wireInCode({ name: 'NoneLow', model: NEON, reasoning: 'none', thinkingConfig: { thinkingLevel: 'LOW', includeThoughts: true } }), { thinkingLevel: 'LOW', includeThoughts: true });
  assert.deepStrictEqual(await wireInCode({ name: 'MaxHigh', model: NEON, reasoning: 'max', thinkingConfig: { thinkingLevel: 'HIGH' } }), { thinkingLevel: 'HIGH' });
  assert.deepStrictEqual(await wireInCode({ name: 'HighMin', model: FLASH_3, reasoning: 'high', thinkingConfig: { thinkingLevel: 'MINIMAL' } }), { thinkingLevel: 'MINIMAL' });

  // What every other adapter reads is the thinking config's own level, never reasoning's.
  const noneLow = await requestOf({ name: 'NoneLow', model: NEON, instruction: 'x', reasoning: 'none', thinkingConfig: { thinkingLevel: 'LOW' } });
  assert.strictEqual(noneLow.reasoning, 'low');
  const maxHigh = await requestOf({ name: 'MaxHigh', model: NEON, instruction: 'x', reasoning: 'max', thinkingConfig: { thinkingLevel: 'HIGH' } });
  assert.strictEqual(maxHigh.reasoning, 'high');

  // Said once per agent, however often it compiles.
  assert.deepStrictEqual(
    warned.filter((m) => /NoneLow/.test(m)),
    ['⚠ NoneLow: thinkingConfig and reasoning are both set; thinkingConfig is used and reasoning is ignored, so keep one (ADR 0172)'],
  );
});

test('in code, the agent\'s thinkingConfig also wins over the deprecated spelling', async () => {
  const sent = await wireInCode({ name: 'OverV1', model: NEON, thinkingConfig: { thinkingLevel: 'MEDIUM' }, generateContentConfig: { thinkingConfig: { thinkingLevel: 'HIGH' }, reasoningEffort: 'max', temperature: 0.2 } });
  assert.deepStrictEqual(sent, { thinkingLevel: 'MEDIUM' });
  const spec = await compileSubagentSpec({ name: 'OverV1', description: 'd', model: NEON, instruction: 'x', thinkingConfig: { thinkingLevel: 'MEDIUM' }, generateContentConfig: { thinkingConfig: { thinkingLevel: 'HIGH' }, reasoningEffort: 'max', temperature: 0.2 } } as never, OFFLINE);
  assert.strictEqual(spec.generateContentConfig.temperature, 0.2);
  assert.ok(!('thinkingConfig' in spec.generateContentConfig) && !('reasoningEffort' in spec.generateContentConfig));
});

test('in code, the deprecated thinkingConfig wins over reasoning too, read as it always was', async (t) => {
  t.mock.method(console, 'warn', () => {});
  // The v1 spelling is mapped for the model (ADR 0047), so HIGH on Gemini 4 stays HIGH with the thoughts asked for.
  const sent = await wireInCode({ name: 'V1Wins', model: NEON, reasoning: 'none', generateContentConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } });
  assert.deepStrictEqual(sent, { thinkingLevel: 'HIGH', includeThoughts: true });
  const req = await requestOf({ name: 'V1Wins', model: NEON, instruction: 'x', reasoning: 'none', generateContentConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } });
  assert.strictEqual(req.reasoning, 'high');
  assert.strictEqual(req.thinkingConfig, undefined);
});

// ── Other models ─────────────────────────────────────────────────────────────

test('a model that is not Gemini\'s reads the nearest neutral setting, and never the payload', async () => {
  const req = await requestOf({ name: 'Agent', model: NEON, instruction: 'x', thinkingConfig: { thinkingLevel: 'MEDIUM' } });
  assert.deepStrictEqual(req.thinkingConfig, { thinkingLevel: 'MEDIUM' });
  assert.strictEqual(req.reasoning, 'medium');
  const body = await capture('openai', { ...req, model: 'gpt-5-mini' }, false, 'gpt-5-mini');
  assert.strictEqual(body.reasoning.effort, 'medium');
  assert.ok(!JSON.stringify(body).includes('thinkingLevel'));
  // A payload with no neutral reading (the dynamic budget) leaves the other model its default.
  const dynamic = await requestOf({ name: 'Agent', model: NEON, instruction: 'x', thinkingConfig: { thinkingBudget: -1 } });
  assert.strictEqual(dynamic.reasoning, undefined);
});

test('a fallback model never receives the primary\'s payload', async () => {
  const seen: ModelRequest[] = [];
  const failing: ModelAdapter = {
    provider: 'gemini',
    model: NEON,
    async *generate(): AsyncIterable<ModelResponse> {
      yield { partial: false, parts: [], error: { code: 'provider_error', message: 'unavailable', status: 503, retryable: true } } as never;
    },
  } as never;
  const fallback: ModelAdapter = {
    provider: 'gemini',
    model: FLASH_3,
    async *generate(request: ModelRequest): AsyncIterable<ModelResponse> {
      seen.push(request);
      yield { partial: false, parts: [{ type: 'text', text: 'ok' }] } as never;
    },
  } as never;
  const req = await requestOf({ name: 'Agent', model: NEON, instruction: 'x', thinkingConfig: { thinkingLevel: 'XHIGH' } });
  for await (const _ of new FallbackAdapter(failing, fallback, { log: () => {} }).generate(req)) void _;
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0]!.model, FLASH_3);
  assert.strictEqual(seen[0]!.thinkingConfig, undefined);
  assert.strictEqual(seen[0]!.reasoning, 'xhigh');
});

// ── Capabilities ─────────────────────────────────────────────────────────────

test('requiredCapabilities reads thinkingConfig, and reads it ahead of reasoning', () => {
  const tools = ['lookup'];
  assert.ok(requiredCapabilities({ tools, thinkingConfig: { thinkingLevel: 'HIGH' } }).includes('thinking_with_tools'));
  assert.ok(!requiredCapabilities({ tools, thinkingConfig: { thinkingLevel: 'MINIMAL' } }).includes('thinking_with_tools'));
  assert.ok(!requiredCapabilities({ tools, thinkingConfig: { thinkingBudget: 0 } }).includes('thinking_with_tools'));
  assert.ok(!requiredCapabilities({ tools, reasoning: 'high', thinkingConfig: { thinkingBudget: 0 } }).includes('thinking_with_tools'));
});
