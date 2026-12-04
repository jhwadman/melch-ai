/**
 * lib/toolRegistry.ts — single source of truth mapping YAML tool names to
 * the engine's own tools.
 *
 * WHY this exists:
 *   a2a_server.ts and syndicate_chat.ts each carried an identical `resolveTools`
 *   switch. The two copies had already begun to drift. Centralising the mapping
 *   here means a newly added tool is available to every entrypoint at once.
 *
 * Every client-side tool here is an own Tool (lib/tools/tool.ts), defined
 * once (a defineTool contract is its own Tool). preload_memory is an own
 * InstructionTool. The server-side tools are own NativeToolMarkers
 * (lib/tools/nativeTools.ts, ADR 0062), which the provider runs.
 */

import { generateImageTool } from './tools/generateImageTool.ts';
import { inspectImageTool } from './tools/inspectImageTool.ts';
import { asTool } from './tools/toolContract.ts';
import { loadMemoryTool, preloadMemoryTool } from './tools/memoryTools.ts';
import {
  COLLECTIONS_SEARCH_MARKER,
  GOOGLE_SEARCH_MARKER,
  URL_CONTEXT_MARKER,
  WEB_SEARCH_MARKER,
  X_SEARCH_MARKER,
} from './tools/nativeTools.ts';
import { isInstructionTool, isNativeToolMarker, isOwnToolset, isTool, toolOf } from './tools/tool.ts';
import { webExtractTool } from './tools/webExtractTool.ts';
import { WIKI_AGENT_TOOL_CONTRACTS } from './tools/wikiTools.ts';
import { SCIENCE_TOOL_CONTRACTS } from './tools/scienceTools.ts';
import { TASK_TOOL_CONTRACTS } from './tools/taskTools.ts';
import { askUserTool } from './runtime/questions.ts';
import { xApiSearchTool } from './tools/xApiSearchTool.ts';
import { runCodeTool } from './tools/runCodeTool.ts';
import { emitVisualTool } from './tools/emitVisualTool.ts';
import { CODE_SANDBOX_ENV } from './sandbox/sandbox.ts';

// Knowledge-bundle tools, derived from their contracts so the YAML names
// can never drift from the definitions. The agentic composites
// (wiki_query/wiki_garden) are deliberately absent: a syndicate reaches
// that behavior by being an agent WITH these primitives.
const WIKI_TOOLS = Object.fromEntries(
  WIKI_AGENT_TOOL_CONTRACTS.map((contract) => [
    contract.name,
    asTool(contract),
  ]),
);

// Science tools (lib/tools/scienceTools.ts): read-only literature and
// registry lookups, derived from their contracts the same way, so the YAML
// name IS the contract name. research.yaml declares them.
const SCIENCE_TOOLS = Object.fromEntries(
  SCIENCE_TOOL_CONTRACTS.map((contract) => [contract.name, asTool(contract)]),
);

// Task list + background-job queue (lib/tools/taskTools.ts): a single-user
// JSON file by default, per-caller lists on Postgres (setTaskBackend). The
// tools only write the queue; scripts/assistant_worker.ts runs the jobs.
// assistant.yaml declares them.
const TASK_TOOLS = Object.fromEntries(
  TASK_TOOL_CONTRACTS.map((contract) => [contract.name, asTool(contract)]),
);

// The built-in tools. The wiki build reads these keys from this literal.
// A plain object literal inherits from Object.prototype, so a YAML naming
// `constructor` or `toString` resolved to a prototype function instead of
// the unknown-tool warning; TOOL_MAP below is the null-prototype copy.
const BUILTIN_TOOLS: Record<string, unknown> = {
  ...WIKI_TOOLS,
  ...SCIENCE_TOOLS,
  ...TASK_TOOLS,
  // Provider-agnostic web search: routes to the model's NATIVE search
  // (Gemini grounding / Anthropic / OpenAI / xAI); omitted with a warning
  // for local models. Prefer this in new YAMLs.
  web_search: WEB_SEARCH_MARKER,
  // Deterministic complement to web_search: client-side URL → clean-text
  // reading (keyless — works on every provider, including local Ollama).
  // current_events.yaml and librarian-style research agents declare it.
  web_extract: webExtractTool,
  // Gemini reads URLs in the conversation server-side; a no-op (reported as
  // dropped by the doctor) on other providers. lib/tools/nativeTools.ts.
  url_context: URL_CONTEXT_MARKER,
  x_search: X_SEARCH_MARKER,
  // X API v2 recent search as a client-side contract, photos transcribed
  // inline — runs on every provider; needs X_BEARER_TOKEN in the server env.
  x_api_search: xApiSearchTool,
  // xAI-only: semantic search over hosted Collections (XAI_COLLECTION_IDS).
  collections_search: COLLECTIONS_SEARCH_MARKER,
  // Gemini-only grounding, kept for backward compatibility.
  google_search: GOOGLE_SEARCH_MARKER,
  generate_image: generateImageTool,
  inspect_image: inspectImageTool,
  // Ask the person mid-turn (lib/runtime/questions.ts): a long-running call
  // that ends the turn input-required; the next message is its answer. Only
  // on an agent the turn runs directly (the schema enforces it).
  ask_user: asTool(askUserTool),
  // Long-term memory (lib/tools/memoryTools.ts, ADR 0059): explicit recall
  // by query, and recall written into the instruction before each request.
  // Both reach the run's memory service, pinned to the root namespace.
  load_memory: asTool(loadMemoryTool),
  preload_memory: preloadMemoryTool,
  // JavaScript in the engine's QuickJS sandbox (lib/tools/runCodeTool.ts,
  // ADR 0137): any provider; runs only under MELCHIZEDEK_CODE_SANDBOX=on.
  run_code: runCodeTool,
  // A chart attached to the answer as a spec the client draws
  // (lib/tools/emitVisualTool.ts, ADR 0172): any provider; published only
  // under MELCHIZEDEK_A2UI_VISUALS=on, to a client that declared a renderer.
  emit_visual: emitVisualTool,
};

// Null-prototype copy (as GUARD_MAP is): resolution and registration go
// through this map, never the literal above.
const TOOL_MAP: Record<string, unknown> = Object.assign(Object.create(null), BUILTIN_TOOLS);

/**
 * Resolve an array of tool-name strings to the registered tools.
 * Unknown names are skipped; `onUnknown` (if provided) is invoked for each so
 * callers can log in their own format.
 */
export function resolveTools(
  toolNames: string[] = [],
  onUnknown?: (name: string) => void,
): any[] {
  return toolNames
    .map((name) => {
      const tool = Object.prototype.hasOwnProperty.call(TOOL_MAP, name) ? TOOL_MAP[name] : undefined;
      if (tool === undefined) {
        onUnknown?.(name);
        return null;
      }
      return tool;
    })
    .filter(Boolean);
}

/**
 * Names the framework itself declares, calls or reads on the wire: the
 * approval, credential and input interrupts, the reflection tool, delegation,
 * structured output and task mode. A consumer's tool under one of them would
 * be mistaken for the framework's own (a forged approval request, a fake
 * transfer), so registerTool refuses them. `ask_user` is the framework's
 * question tool; only that tool may be registered under it.
 */
export const RESERVED_TOOL_NAMES: readonly string[] = [
  'adk_request_confirmation',
  'adk_request_credential',
  'adk_request_input',
  'ask_user',
  'adk_handle_model_error',
  'transfer_to_agent',
  'set_model_response',
  'finish_task',
];

/** Whether `tool` is the framework's own ask_user (the own Tool, or the registry's wrapper of it). */
function isFrameworkAskUser(tool: unknown): boolean {
  return tool === askUserTool || tool === TOOL_MAP.ask_user || (!!tool && typeof tool === 'object' && toolOf(tool) === askUserTool);
}

/** The reserved name `name` or `tool` would take, if any. */
function reservedNameOf(name: string, tool: unknown): string | undefined {
  const own = tool && typeof tool === 'object' ? (tool as { name?: unknown }).name : undefined;
  for (const candidate of [name, typeof own === 'string' ? own : undefined]) {
    if (!candidate || !RESERVED_TOOL_NAMES.includes(candidate)) continue;
    if (candidate === 'ask_user' && isFrameworkAskUser(tool)) continue;
    return candidate;
  }
  return undefined;
}

/**
 * Make a tool resolvable by name from a syndicate YAML's `tools:` list.
 *
 * For package consumers: the registry is otherwise closed (YAML can name
 * only what is registered, never load code), and editing this file under
 * node_modules is not an option. Registering is the same deliberate act of
 * exposure as listing a tool above — it happens in your code, where a
 * reviewer reads it. Pass a `defineTool` contract (lib/tools/toolContract.ts),
 * or any own Tool, InstructionTool, NativeToolMarker or Toolset
 * (lib/tools/tool.ts). An ADK tool (anything with `runAsync`) is refused:
 * the ADK runtime that ran one left in 1.0.0 (ADR 0107); wrap its logic in
 * defineTool. Replacing a built-in requires `{ override: true }`. A reserved framework
 * name (RESERVED_TOOL_NAMES), as the registry name or the tool's own, is
 * refused whatever the options say.
 */
export function registerTool(
  name: string,
  tool: unknown,
  options: { override?: boolean } = {},
): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) {
    throw new Error(`registerTool: '${name}' is not a valid tool name`);
  }
  const reserved = reservedNameOf(name, tool);
  if (reserved) {
    throw new Error(`registerTool: '${reserved}' is reserved by the framework (${RESERVED_TOOL_NAMES.join(', ')}); register the tool under another name`);
  }
  if (Object.prototype.hasOwnProperty.call(TOOL_MAP, name) && !options.override) {
    throw new Error(`registerTool: '${name}' is already registered (pass { override: true } to replace it)`);
  }
  const t = tool as Record<string, unknown>;
  if (!t || typeof t !== 'object') throw new Error(`registerTool: '${name}' is not a tool`);
  if ('runAsync' in t) {
    throw new Error(`registerTool: '${name}' is an ADK tool, which melchizedek-agents 1.0.0 no longer runs (ADR 0107); define it with defineTool (melchizedek-agents) instead`);
  }
  const isContract = 'schema' in t && typeof t.execute === 'function';
  if (isContract && !isTool(tool)) TOOL_MAP[name] = asTool(tool as any);
  else if (isTool(tool) || isInstructionTool(tool) || isNativeToolMarker(tool) || isOwnToolset(tool)) TOOL_MAP[name] = tool;
  else throw new Error(`registerTool: '${name}' is not a tool (pass a defineTool contract, or an own Tool, InstructionTool, NativeToolMarker or Toolset)`);
}

/** Names a YAML can declare under `tools:` right now. */
export function registeredToolNames(): string[] {
  return Object.keys(TOOL_MAP).sort();
}

/** What a registered tool is, as the registry can tell it from the tool itself. */
export type RegisteredToolKind =
  /** A function the model calls and this engine runs (an own Tool, a defineTool contract). */
  | 'function'
  /** A function tool that does nothing until the operator meets `condition` (run_code: the code sandbox switch). */
  | 'conditional'
  /** A server-side tool the model's provider runs (a NativeToolMarker: web_search, url_context, …), dropped on a provider without it. */
  | 'provider'
  /** Text added to each request's instruction, never called (an InstructionTool: preload_memory). */
  | 'instruction'
  /** A set of tools listed afresh before each request (a Toolset). */
  | 'toolset';

/** One tool a YAML can declare under `tools:`, described from what the registry holds. */
export interface RegisteredTool {
  name: string;
  /**
   * What the tool says it does: a function tool's declared description (the
   * text the model reads), a provider tool's description for a reader; ''
   * for an instruction tool or a toolset, which carry none.
   */
  description: string;
  kind: RegisteredToolKind;
  /** For `conditional`: what must hold, as the operator sets it (e.g. `MELCHIZEDEK_CODE_SANDBOX=on`). */
  condition?: string;
}

/**
 * The tools that need an operator's switch to work, by identity: the
 * registry's own run_code (lib/tools/runCodeTool.ts, ADR 0137). A tool a
 * consumer registers under the same name is not this one, and carries no
 * condition.
 */
const TOOL_CONDITIONS = new Map<unknown, string>([[runCodeTool, `${CODE_SANDBOX_ENV}=on`]]);

/** A Tool's declared description; '' when its declaration has none or throws. */
function declaredDescription(tool: { declaration(): { description?: unknown } }): string {
  try {
    const description = tool.declaration().description;
    return typeof description === 'string' ? description : '';
  } catch {
    return '';
  }
}

/** One registered tool, described. */
function describeRegistered(name: string, tool: unknown): RegisteredTool {
  if (isNativeToolMarker(tool)) return { name, description: tool.description, kind: 'provider' };
  if (isTool(tool)) {
    const condition = TOOL_CONDITIONS.get(tool);
    return { name, description: declaredDescription(tool), kind: condition ? 'conditional' : 'function', ...(condition ? { condition } : {}) };
  }
  if (isInstructionTool(tool)) return { name, description: '', kind: 'instruction' };
  return { name, description: '', kind: 'toolset' };
}

/**
 * Every tool a YAML can declare under `tools:` right now, the built-ins and
 * any a consumer registered, sorted by name (the order registeredToolNames
 * gives): each one's name, its description and its kind (RegisteredToolKind).
 * Read from the tools themselves; it calls nothing but a function tool's
 * `declaration()`, and changes nothing. Credentials a tool reads when it
 * runs (a provider key for generate_image, X_BEARER_TOKEN for x_api_search)
 * are not conditions here: the tool says so in its own answer.
 */
export function registeredTools(): RegisteredTool[] {
  return registeredToolNames().map((name) => describeRegistered(name, TOOL_MAP[name]));
}
