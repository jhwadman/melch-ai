/**
 * lib/decisions/providers.ts — the decision models' wires, behind one call.
 *
 * WHY this file exists:
 *   TypeSafe's Jev and Google's Gemini Decision models answer the same three
 *   question types over different requests. `askProvider` takes the engine's
 *   questions and returns the engine's answers; nothing above it knows which
 *   provider ran.
 *
 * WHERE REQUESTS GO (the transport rule of lib/models/gateway.ts: a direct
 * key wins unless the gateway is preferred, a funded gateway stands in):
 *   jev-*               TypeSafe's System One, or a gateway's System One route
 *   gemini-decision-*   https://generativelanguage.googleapis.com/v1beta/decisions
 *                       with the Gemini API key, or a gateway's System One route
 *
 *   Gemini's own route is a separate request, not a variant of the other: its
 *   text field (`input`), auth header, yes/no criteria keys and usage names
 *   all differ. It is raw `fetch`, not @google/genai, which is pinned exact
 *   and reached by the Gemini adapter, the image tools and embeddings only.
 *
 *   GEMINI_PLATFORM=vertex has no route here: Google Cloud serves Decisions
 *   on another host with another auth and error shape.
 *
 * To add a provider: a prefix in `decisionProvider`, its key, its request.
 */

import { credentialEnv, credentialValue } from '../models/credentialSource.ts';
import { platformFromEnv } from '../models/endpoints.ts';
import { GATEWAY_KEY_ENV, gatewayConfig, planTransport } from '../models/gateway.ts';
import { decide, JevError, jevEndpoint, TYPESAFE_KEY_ENV } from '../models/jev.ts';
import type { JevQuestion } from '../models/jev.ts';
import { fetchWithRetry, isRetryableStatus } from '../models/retry.ts';
import type { DecisionConfig, DecisionQuestion } from './config.ts';
import { DecisionError } from './errors.ts';
import type { DecisionErrorCode } from './errors.ts';

export type DecisionProvider = 'typesafe' | 'gemini';

export const GEMINI_DECISIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/decisions';

/** The provider of a decision model's id, or null when the id is not one. */
export function decisionProvider(model: string): DecisionProvider | null {
  if (/^jev-/.test(model)) return 'typesafe';
  if (/^gemini-decision-/.test(model)) return 'gemini';
  return null;
}

export interface DecisionAnswer {
  type: DecisionQuestion['type'];
  /** yes_no: true at a probability of 0.5 and above. choice: the option. score: the most probable level. */
  value: boolean | string | number;
  /** yes_no: the probability of the value given. choice and score: the provider's own figure. */
  confidence: number;
  /** yes_no: `true` and `false`. choice: each option. score: each level. */
  probabilities: Record<string, number>;
  /** score only: the probability-weighted mean level. */
  mean?: number;
  /** The confidence is below the question's `min_confidence`. */
  unsure: boolean;
}

export interface DecisionUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderCall {
  config: DecisionConfig;
  /** The context and the input, as one text. */
  text: string;
  /** A caller's own key (BYOK): the call is then direct. */
  apiKey?: string;
  signal?: AbortSignal;
  onRetry?: (retries: number) => void;
}

export interface ProviderAnswer {
  answers: Record<string, DecisionAnswer>;
  usage: DecisionUsage;
}

/** Where a model's decisions are served from now: `direct`, or `gateway:<id>`. */
export function decisionTransport(model: string, apiKey?: string): string {
  const plan = planTransport(model, { callerKey: !!apiKey });
  return plan.transport === 'gateway' ? `gateway:${plan.gateway!.id}` : 'direct';
}

export async function askProvider(call: ProviderCall): Promise<ProviderAnswer> {
  const { model } = call.config;
  const direct = decisionTransport(model, call.apiKey) === 'direct';
  try {
    return await (direct && decisionProvider(model) === 'gemini' ? askGemini(call) : askSystemOne(call, direct));
  } catch (err) {
    if (call.signal?.aborted) throw new DecisionError('DECISION_CANCELLED', `The decision on ${model} was cancelled before it answered.`);
    if (!(err instanceof DecisionError)) throw err;
    // A provider may echo a key, and fetch quotes a malformed one; the cause would carry it too, so it is dropped.
    throw new DecisionError(err.code, withoutKeys(err.message, call.apiKey), { retryable: err.retryable, ...(err.status !== undefined ? { status: err.status } : {}) });
  }
}

const GEMINI_KEY_ENVS = ['GOOGLE_GENAI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY'];

/** A message with every key this call could have used removed. */
function withoutKeys(message: string, apiKey: string | undefined): string {
  const keys = [apiKey, ...[...GEMINI_KEY_ENVS, TYPESAFE_KEY_ENV, GATEWAY_KEY_ENV].map((name) => credentialValue(name))];
  // As written and trimmed: a header is sent trimmed, so an echo is too.
  const forms = keys.flatMap((k) => (k?.trim() ? [k, k.trim()] : []));
  return forms.reduce((text, key) => text.replaceAll(key, '[key]'), message);
}

// ── System One: Jev direct, and either model through a gateway ───────────────

async function askSystemOne(call: ProviderCall, direct: boolean): Promise<ProviderAnswer> {
  const { config, text, apiKey, signal, onRetry } = call;
  const questions = Object.fromEntries(Object.entries(config.questions).map(([name, q]) => [name, systemOneQuestion(q)]));
  const endpoint = jevEndpoint(direct ? (apiKey ? { apiKey } : {}) : { gateway: gatewayConfig() });
  try {
    const res = await decide({ model: config.model, state: text, questions }, { endpoint, ...(signal ? { signal } : {}), ...(onRetry ? { onRetry } : {}) });
    return {
      answers: readAnswers(config, res.answers as Record<string, unknown>, endpoint.label),
      usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
    };
  } catch (err) {
    if (err instanceof JevError) throw fromJevError(err);
    throw err;
  }
}

function systemOneQuestion(q: DecisionQuestion): JevQuestion {
  if (q.type === 'yes_no') return { type: 'noul', instructions: q.ask, ...(q.yes && q.no ? { criteria: { true: q.yes, false: q.no } } : {}) };
  if (q.type === 'choice') return { type: 'choice', instructions: q.ask, criteria: q.options };
  return { type: 'score', instructions: q.ask, criteria: q.levels };
}

const JEV_CODES: Record<JevError['code'], DecisionErrorCode> = {
  TYPESAFE_MISSING_KEY: 'DECISION_MISSING_KEY',
  TYPESAFE_SCHEMA_REQUIRED: 'DECISION_BAD_FILE',
  TYPESAFE_SCHEMA_UNSUPPORTED: 'DECISION_BAD_FILE',
  TYPESAFE_HTTP_ERROR: 'DECISION_HTTP_ERROR',
  TYPESAFE_UNREACHABLE: 'DECISION_UNREACHABLE',
  TYPESAFE_BAD_ANSWER: 'DECISION_BAD_ANSWER',
};

const fromJevError = (err: JevError): DecisionError =>
  new DecisionError(JEV_CODES[err.code], err.message, { retryable: err.retryable, ...(err.status !== undefined ? { status: err.status } : {}) });

// ── Gemini's Decisions API ───────────────────────────────────────────────────

/** Codes Google answers a blocked input with, on a 400. */
const BLOCKED = new Set(['safety', 'prohibited_content', 'blocklist', 'image_safety', 'content_blocked']);

function geminiKey(): string | undefined {
  for (const name of GEMINI_KEY_ENVS) {
    const value = credentialValue(name)?.trim();
    if (value) return value;
  }
  return undefined;
}

async function askGemini(call: ProviderCall): Promise<ProviderAnswer> {
  const { config, text, signal, onRetry } = call;
  if (!call.apiKey && platformFromEnv('gemini', credentialEnv()) === 'vertex') {
    throw new DecisionError('DECISION_MISSING_KEY', `${config.model} runs on the Gemini API, and Vertex AI is selected (GEMINI_PLATFORM or GOOGLE_GENAI_USE_VERTEXAI): unset it and set GOOGLE_GENAI_API_KEY, or set MODEL_GATEWAY_PREFER=gateway with a MODEL_GATEWAY.`);
  }
  const key = call.apiKey?.trim() || geminiKey();
  if (!key) {
    throw new DecisionError('DECISION_MISSING_KEY', `GOOGLE_GENAI_API_KEY is not set, so ${config.model} has no route (a key from https://aistudio.google.com/apikey, or a MODEL_GATEWAY).`);
  }
  const body = {
    model: config.model,
    input: text,
    questions: Object.fromEntries(Object.entries(config.questions).map(([name, q]) => [name, geminiQuestion(q)])),
  };
  let res: Response;
  try {
    const out = await fetchWithRetry(
      GEMINI_DECISIONS_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      },
      { ...(signal ? { signal } : {}), onRetry: ({ retries }) => onRetry?.(retries) },
    );
    res = out.response;
  } catch (err) {
    throw new DecisionError('DECISION_UNREACHABLE', `Could not reach the Gemini Decisions API (${err instanceof Error ? err.message : String(err)}).`, { retryable: true });
  }
  if (!res.ok) throw await geminiFailure(res, config.model);
  let data: { answers?: unknown; usage?: Record<string, unknown> };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    throw new DecisionError('DECISION_BAD_ANSWER', 'Gemini answered with something other than JSON.');
  }
  return {
    answers: readAnswers(config, data?.answers, 'Gemini'),
    usage: { inputTokens: count(data?.usage?.total_input_tokens), outputTokens: count(data?.usage?.total_output_tokens) },
  };
}

function geminiQuestion(q: DecisionQuestion): Record<string, unknown> {
  if (q.type === 'yes_no') return { type: 'noul', instructions: q.ask, ...(q.yes && q.no ? { criteria: { true_description: q.yes, false_description: q.no } } : {}) };
  if (q.type === 'choice') return { type: 'choice', instructions: q.ask, criteria: q.options };
  return { type: 'score', instructions: q.ask, criteria: q.levels };
}

async function geminiFailure(res: Response, model: string): Promise<DecisionError> {
  const raw = (await res.text().catch(() => '')).slice(0, 4000);
  let error: { code?: unknown; message?: unknown } | undefined;
  try {
    error = (JSON.parse(raw) as { error?: typeof error }).error;
  } catch {
    // Not JSON: the text is the detail.
  }
  const detail = typeof error?.message === 'string' ? error.message : raw;
  if (typeof error?.code === 'string' && BLOCKED.has(error.code)) {
    return new DecisionError('DECISION_BLOCKED', `Gemini blocked this input (${error.code}): ${detail}`, { status: res.status });
  }
  return new DecisionError('DECISION_HTTP_ERROR', `Gemini returned ${res.status} for ${model}: ${detail}`, { retryable: isRetryableStatus(res.status), status: res.status });
}

// ── Answers ──────────────────────────────────────────────────────────────────

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const isProbability = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;

/** Every question's answer in the engine's terms; an answer that does not fit its question is an error, never a guess. */
function readAnswers(config: DecisionConfig, raw: unknown, label: string): Record<string, DecisionAnswer> {
  if (!raw || typeof raw !== 'object') throw new DecisionError('DECISION_BAD_ANSWER', `${label} answered without an answers map.`);
  const out: Record<string, DecisionAnswer> = {};
  for (const [name, q] of Object.entries(config.questions)) {
    const answer = readAnswer(q, (raw as Record<string, unknown>)[name]);
    if (!answer) throw new DecisionError('DECISION_BAD_ANSWER', `${label} gave no usable ${q.type} answer for "${name}".`);
    out[name] = { ...answer, unsure: q.min_confidence !== undefined && answer.confidence < q.min_confidence };
  }
  return out;
}

function readAnswer(q: DecisionQuestion, raw: unknown): Omit<DecisionAnswer, 'unsure'> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const a = raw as Record<string, unknown>;
  if (q.type === 'yes_no') {
    if (a.type !== 'noul' || !isProbability(a.noul)) return undefined;
    const p = a.noul;
    // Computed for every provider: Jev returns no confidence for a yes/no.
    return { type: 'yes_no', value: p >= 0.5, confidence: Math.max(p, 1 - p), probabilities: { true: p, false: 1 - p } };
  }
  const probabilities = probabilitiesOf(a.probabilities, q.type === 'choice' ? Object.keys(q.options) : q.levels.map((_, level) => String(level)));
  if (q.type === 'choice') {
    if (a.type !== 'choice' || typeof a.choice !== 'string' || !Object.hasOwn(q.options, a.choice)) return undefined;
    const confidence = isProbability(a.confidence) ? a.confidence : probabilities[a.choice];
    return isProbability(confidence) ? { type: 'choice', value: a.choice, confidence, probabilities } : undefined;
  }
  if (a.type !== 'score' || typeof a.score !== 'number' || !(a.score >= 0 && a.score <= q.levels.length - 1)) return undefined;
  const value = mostProbableLevel(probabilities) ?? Math.round(a.score);
  const confidence = isProbability(a.confidence) ? a.confidence : probabilities[String(value)];
  return isProbability(confidence) ? { type: 'score', value, confidence, probabilities, mean: a.score } : undefined;
}

/** The probabilities of the question's own options or levels; anything else in the answer is ignored. */
function probabilitiesOf(raw: unknown, keys: string[]): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const given = raw as Record<string, unknown>;
  return Object.fromEntries(keys.flatMap((key) => (Object.hasOwn(given, key) && isProbability(given[key]) ? [[key, given[key]] as const] : [])));
}

/** The level with the highest probability, the lower one on a tie. */
function mostProbableLevel(probabilities: Record<string, number>): number | undefined {
  let best: [number, number] | undefined;
  for (const [key, p] of Object.entries(probabilities)) {
    const level = Number(key);
    if (!best || p > best[1] || (p === best[1] && level < best[0])) best = [level, p];
  }
  return best?.[0];
}
