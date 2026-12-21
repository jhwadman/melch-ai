/**
 * lib/workflow/decisionNode.ts — a workflow `decision:` node: a decision
 * file (lib/decisions/) run once on the previous node's output.
 *
 *   INPUT    the previous node's output, or the message after START: a text
 *            as it is, anything else as its JSON.
 *   OUTPUT   an object with each question's value, `decision` (the full
 *            result, with probabilities), `input` (what was decided on, as
 *            an ask_user node's output carries it: an agent after this node
 *            sees its input and nothing else, so without it a routed agent
 *            would never read the message) and, when the node sets `route_key`,
 *            `route`: the routed question's value as text, or `unsure` when
 *            that answer is. The hidden route step reads `route`, so a map
 *            with no `unsure` key sends an unsure answer to its `default`.
 *   EVENT    one, shaped as a tool node's is, authored by the node. Its
 *            functionResponse leaves `input` out: that text is the person's
 *            or another node's, and a guard reads responses as evidence.
 *
 * A failed decision throws, and the scheduler's retry, timeout and error
 * event apply as to any node. The file is loaded and checked before the walk
 * starts (lib/decisions/references.ts). The input is untrusted text the
 * model decides about, never an instruction this module acts on.
 */

import { runDecision } from '../decisions/run.ts';
import type { DecisionResult } from '../decisions/run.ts';
import { createTurnEvent } from '../runtime/events.ts';
import type { TurnContent, TurnEvent } from '../runtime/events.ts';
import { UNSURE_ROUTE_KEY } from '../workflowConfig.ts';
import type { DecisionNode } from './graph.ts';
import type { NodeResult, NodeRun, NodeRunner } from './scheduler.ts';
import { enrichNodeEvent } from './toolNode.ts';

/** The name a decision's event carries, where a tool node's carries its tool. */
export const DECISION_CALL = 'decide';

export interface DecisionNodeContext {
  invocationId: string;
  /** Receives the node's event, before the run resolves. */
  onEvent?: (event: TurnEvent) => void;
}

/** A decision's result as a node or a script reads it: each question's value, and the whole result under `decision`. */
export function decisionOutput(result: DecisionResult): Record<string, unknown> {
  return { ...Object.fromEntries(Object.entries(result.answers).map(([name, answer]) => [name, answer.value])), decision: result };
}

/** A message as its text; any other value as it is, an agent's own JSON with a `parts` list included. */
function inputOf(input: unknown): unknown {
  const parts = input !== null && typeof input === 'object' ? (input as TurnContent).parts : undefined;
  if (Array.isArray(parts) && parts.length && parts.every((p) => typeof p?.text === 'string')) return parts.map((p) => p.text).join('');
  return input ?? '';
}

export async function runDecisionNode(node: DecisionNode, run: NodeRun, context: DecisionNodeContext): Promise<NodeResult> {
  if (!node.config) throw new Error(`workflow node '${node.name}': ${node.file} was not loaded`);
  const apiKey = node.apiKey?.();
  const input = inputOf(run.input);
  const result = await runDecision(node.config, typeof input === 'string' ? input : JSON.stringify(input), { signal: run.signal, ...(apiKey ? { apiKey } : {}) });
  const response = decisionOutput(result);
  if (node.question !== undefined) {
    const answer = result.answers[node.question]!;
    response.route = answer.unsure ? UNSURE_ROUTE_KEY : String(answer.value);
  }
  const output = { ...response, input };
  const event = createTurnEvent({
    invocationId: context.invocationId,
    author: node.name,
    content: { role: 'user', parts: [{ functionResponse: { id: `${run.path}:${run.runId}`, name: DECISION_CALL, response } }] },
    branch: run.branch,
  });
  event.output = output;
  context.onEvent?.(enrichNodeEvent(event, run, context));
  return { output };
}

/** A scheduler runner that runs decision nodes and hands every other run to `next`, as toolNodeRunner does. */
export function decisionNodeRunner(context: DecisionNodeContext, next: NodeRunner): NodeRunner {
  return (run) => (run.target.kind === 'decision' ? runDecisionNode(run.target, run, context) : next(run));
}
