/**
 * lib/workflowConfig.ts — the `workflow:` block's contract: its types, the
 * names it reserves, and the pure helpers the schema (lib/syndicateSchema.ts),
 * the compiler (lib/workflow.ts) and the turn runner share. No imports
 * beyond types, so the schema can read it without pulling the compiler in.
 */


/** `START` in an edge chain: the graph's entry. Not a node. */
export const START_NAME = 'START';
/** The routing-map key that catches an unmatched route. */
export const DEFAULT_ROUTE_KEY = 'default';
/** The routing-map key a decision node's unsure answer takes. */
export const UNSURE_ROUTE_KEY = 'unsure';
/** Suffix of the hidden step inserted after an agent a routing map follows. */
export const ROUTE_STEP_SUFFIX = '__route';

/** One element of an edge chain: a name, several names (fan-out or fan-in), or a routing map. */
export type EdgeElement = string | string[] | Record<string, string | string[]>;

export interface RetryYaml {
  /** Attempts including the first. 1 = no retry. Default 5 in ADK. */
  max_attempts?: number;
  /** Seconds before the first retry. */
  initial_delay?: number;
  max_delay?: number;
  backoff_factor?: number;
  /** Randomness of the backoff: 0 none, default 1 (ADK's). */
  jitter?: number;
  /** Error names a failure is retried on (its class's or its `name`); every error when absent. */
  exceptions?: string[];
}

/** Per-node settings. A node is an agent (modifiers only) or exactly one of the kinds. */
export interface WorkflowNodeYaml {
  /** Pause and ask the person this; the reply becomes the node's output. */
  ask_user?: string;
  /** JSON Schema a structured reply to `ask_user` must satisfy. A plain-text reply passes as is. */
  schema?: Record<string, unknown>;
  /** Wait for every predecessor, then output `{ <predecessor>: <output> }`. */
  join?: true;
  /** Run this agent once per item of a list input, concurrently; output the list of results. */
  map?: string;
  /** Concurrency of `map`. Default 8. */
  max_parallel?: number;
  /** Run this registry tool with the node input as its arguments. */
  tool?: string;
  /** Run this decision file (lib/decisions/) on the node input. `route_key` names the question a routing map reads. */
  decision?: string;
  /** Property of a JSON output holding the route (agents, default "route"), or the question a decision node routes on. */
  route_key?: string;
  retry?: RetryYaml;
  /** Seconds this node may run before it fails. */
  timeout?: number;
}

export interface WorkflowConfig {
  /** Chains, each a list of elements; `START` begins at least one of them. */
  edges: EdgeElement[][];
  nodes?: Record<string, WorkflowNodeYaml>;
  /** Nodes that may run at once. Default: unbounded. */
  max_concurrency?: number;
}

/** True when the syndicate is a graph (a `workflow:` block is present). */
export function isWorkflowSyndicate(config: { workflow?: unknown }): config is { workflow: WorkflowConfig } {
  return !!config.workflow && typeof config.workflow === 'object';
}

export const NODE_KINDS = ['ask_user', 'join', 'map', 'tool', 'decision'] as const;

/** The kind a node entry declares, or undefined for a modifier-only entry (an agent). */
export function nodeKind(node: WorkflowNodeYaml | undefined): (typeof NODE_KINDS)[number] | undefined {
  if (!node) return undefined;
  return NODE_KINDS.find((k) => node[k] !== undefined);
}

/** What a routing map after a node needs of it, or undefined: only an agent, a tool or a decision emits a route, and a decision routes on a named question. */
export function routingMapProblem(name: string, isAgent: boolean, node: WorkflowNodeYaml | undefined, map: object): string | undefined {
  const kind = nodeKind(node);
  if (kind === 'decision') {
    if (node!.route_key === undefined) return `'${name}' is a decision; set route_key on its node to the question this map routes on`;
    if (!Object.hasOwn(map, UNSURE_ROUTE_KEY) && !Object.hasOwn(map, DEFAULT_ROUTE_KEY)) return `a routing map after the decision '${name}' needs an ${UNSURE_ROUTE_KEY} or a ${DEFAULT_ROUTE_KEY} route`;
    return undefined;
  }
  return isAgent || kind === 'tool' ? undefined : `'${name}' is a ${kind ?? 'node'}; only an agent, a tool or a decision node emits a route`;
}

/** Every name an edge element references (`START` excluded). */
export function elementNames(element: EdgeElement): string[] {
  if (typeof element === 'string') return element === START_NAME ? [] : [element];
  if (Array.isArray(element)) return element;
  return Object.values(element).flatMap((v) => (Array.isArray(v) ? v : [v]));
}

/**
 * The route an output names: the `routeKey` property of an object (a parsed
 * JSON output), else the trimmed text. Never undefined, so an edge with a
 * `default` key always has something to fall back from. It lives in
 * lib/workflow/route.ts.
 */
export { routeOf } from './workflow/route.ts';

/** A pause raised by an `ask_user` node, read from the run's events (`adk_request_input`). */
export interface PendingInput {
  /** The interrupt id. A plain-text next message answers it. */
  id: string;
  /** The node that asked. */
  node: string;
  /** The question. */
  message: string;
  payload?: unknown;
  /** JSON Schema a structured answer must satisfy, when the node declared one. */
  schema?: unknown;
  /**
   * For a question asked inside a delegated subagent (ADR 0110): the agents
   * from the turn's own agent down to the one that asked, `node` last.
   * Absent when the turn's own agent (or a workflow node) asked.
   */
  path?: string[];
}

/** ADK's function-call name for a workflow input request. */
export const INPUT_REQUEST = 'adk_request_input';

/** The request an `adk_request_input` call carries, or undefined for another call. */
export function inputRequestFrom(author: string | undefined, call: { name?: string; args?: Record<string, unknown> }): PendingInput | undefined {
  if (call.name !== INPUT_REQUEST) return undefined;
  const args = call.args ?? {};
  return {
    id: String(args.interruptId ?? ''),
    node: author ?? '',
    message: typeof args.message === 'string' ? args.message : '',
    ...(args.payload !== undefined && args.payload !== null ? { payload: args.payload } : {}),
    ...(args.response_schema !== undefined && args.response_schema !== null ? { schema: args.response_schema } : {}),
  };
}

/** One line a person can read: what the workflow is waiting for. */
export function describeInput(input: PendingInput): string {
  const options = (input.payload as { options?: unknown } | undefined)?.options;
  const choices = Array.isArray(options) && options.length ? ` (${options.join(' / ')})` : '';
  return `${input.node} asks: ${input.message || '(no question text)'}${choices}`;
}
