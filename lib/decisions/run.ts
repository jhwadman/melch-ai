/**
 * lib/decisions/run.ts — one decision, run.
 *
 * `runDecision(config, input)` puts the file's context before the input,
 * asks the model every question in one call, and returns typed answers with
 * their probabilities and which of them are unsure.
 *
 * The call goes through `traceModelCall`, so its tokens and cost reach the
 * ledger, and inside a turn it counts against the turn's step limit and stops
 * with it. The span carries `decision.name` and `decision.hash`; it never
 * carries the input or the answers of a call that succeeds; a failed one
 * records the provider's message, which may quote the input. Outside a turn a decision counts in
 * provider budgets, not in an agent's.
 *
 * The input is untrusted text: it is what the model decides about, and
 * nothing here acts on it.
 */

import { createHash } from 'node:crypto';

import { stableStringify } from '../observability/lineage.ts';
import { traceModelCall } from '../observability/run.ts';
import { setLlmSpanAttribute } from '../observability/tracer.ts';
import { currentTurnSignal } from '../runtime/turnControl.ts';
import type { DecisionConfig } from './config.ts';
import { DecisionError } from './errors.ts';
import { askProvider, decisionProvider, decisionTransport } from './providers.ts';
import type { DecisionAnswer, DecisionUsage } from './providers.ts';

export interface DecisionResult {
  /** The file's `decision_name`. */
  decision: string;
  model: string;
  answers: Record<string, DecisionAnswer>;
  /** The questions whose answer is below its `min_confidence`. */
  unsure: string[];
  usage: DecisionUsage;
  latencyMs: number;
  /** `direct`, or `gateway:<id>`. */
  transport: string;
}

export interface RunDecisionOptions {
  signal?: AbortSignal;
  /** A caller's own key for the model's provider (BYOK); the call is then direct. */
  apiKey?: string;
}

/** Sixteen hex digits naming a decision's content, whatever its key order. */
export const decisionHash = (config: DecisionConfig): string => createHash('sha256').update(stableStringify(config)).digest('hex').slice(0, 16);

/** Runs a decision on a text, or on an object sent as its JSON. Throws DecisionError. */
export async function runDecision(config: DecisionConfig, input: string | object, options: RunDecisionOptions = {}): Promise<DecisionResult> {
  const { apiKey } = options;
  const signals = [options.signal, currentTurnSignal()].filter((s) => s !== undefined);
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  const provider = decisionProvider(config.model);
  if (!provider) throw new DecisionError('DECISION_BAD_FILE', `${config.model} is not a decision model: use a jev-* or a gemini-decision-* id.`);
  const body = typeof input === 'string' ? input.trim() : JSON.stringify(input);
  if (!body) throw new DecisionError('DECISION_EMPTY_INPUT', `${config.decision_name} was given nothing to decide about.`);
  const context = config.context?.trim();
  const transport = decisionTransport(config.model, apiKey);
  const started = performance.now();
  let asked = false;
  try {
    const { answers, usage } = await traceModelCall({ provider, model: config.model }, async () => {
      asked = true;
      setLlmSpanAttribute('decision.name', config.decision_name);
      setLlmSpanAttribute('decision.hash', decisionHash(config));
      setLlmSpanAttribute('llm.transport', transport);
      const result = await askProvider({
        config,
        text: context ? `${context}\n\n${body}` : body,
        ...(apiKey ? { apiKey } : {}),
        ...(signal ? { signal } : {}),
        onRetry: (retries) => setLlmSpanAttribute('llm.retries', retries),
      });
      return { result, usage: result.usage };
    });
    return {
      decision: config.decision_name,
      model: config.model,
      answers,
      unsure: Object.keys(answers).filter((name) => answers[name]!.unsure),
      usage,
      latencyMs: Math.round(performance.now() - started),
      transport,
    };
  } catch (err) {
    if (err instanceof DecisionError || asked) throw err;
    throw new DecisionError('DECISION_REFUSED', err instanceof Error ? err.message : String(err), { cause: err });
  }
}
