import { parse } from 'yaml';
import * as fs from 'fs';
import * as path from 'path';
import { createClient } from '@supabase/supabase-js';
import { hasSupabaseCredentials } from './persistence/supabaseProvider.ts';
import { validateSyndicateConfig } from './syndicateSchema.ts';
import { v1SpellingsOf } from './agentDialect.ts';
import type { DispatchConfig } from './dispatch.ts';

export type { DispatchConfig } from './dispatch.ts';
import type { SkillsConfig } from './tools/skillToolset.ts';
import type { OpenApiConfig } from './tools/openapiTools.ts';
import type { McpAuthConfig } from './tools/oauthTools.ts';
import type { McpTransportKind } from './tools/mcpTransports.ts';
import type { McpServerConfig } from './tools/mcpToolFactory.ts';
import type { ContextSetting, ExampleConfig } from './compile.ts';
export type { OpenApiConfig } from './tools/openapiTools.ts';
export type { SkillsConfig } from './tools/skillToolset.ts';
import type { WorkflowConfig } from './workflowConfig.ts';
import type { GeminiThinkingConfig, ReasoningSetting } from './models/contract.ts';
export type { WorkflowConfig } from './workflowConfig.ts';
export type { ScriptConfig } from './script/config.ts';
import type { ScriptConfig } from './script/config.ts';
import { resolveAgentsDir } from './project.ts';
import { dropSecretMetadata } from './observability/metadata.ts';
import type { Metadata } from './observability/metadata.ts';

// ── Types ─────────────────────────────────────────────────
// Property names mirror their ADK counterparts 1:1.
// Sources:
//   LlmAgentConfig      → Google ADK 2.2 :: agents/llm_agent.d.ts
//   BaseAgentConfig     → Google ADK 2.2 :: agents/base_agent.d.ts
//   GenerateContentConfig → @google/genai :: GenerateContentConfig

export interface ThinkingConfig {
  /** Token budget for internal reasoning. 0 = off, -1 = dynamic. */
  thinkingBudget?: number;
  /** Stream the thinking trace in the response. */
  includeThoughts?: boolean;
}

/**
 * How hard an agent reasons, on any provider (ADR 0047): a level, or a token
 * budget. The engine's model contract (lib/models/contract.ts) defines it.
 * The compiler maps it to the field the agent's provider reads
 * (lib/compile.ts reasoningConfig); `thinkingConfig` and `reasoningEffort`
 * inside generateContentConfig are the older, provider-specific spelling.
 */
export type { GeminiThinkingConfig, ReasoningLevel, ReasoningSetting } from './models/contract.ts';

export interface SafetySetting {
  category: string;
  threshold: string;
}

/**
 * Maps to GenerateContentConfig from @google/genai.
 * Controls model sampling and generation behaviour.
 * ⚠ Do NOT set `tools` here — use the top-level `tools` field on the agent.
 * ⚠ Do NOT set `thinkingConfig` via the tools param — use this block.
 */
export interface GenerateContentConfig {
  temperature?: number;
  topP?: number;
  topK?: number;
  maxOutputTokens?: number;
  stopSequences?: string[];
  candidateCount?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  seed?: number;
  responseMimeType?: string;
  safetySettings?: SafetySetting[];
  /** Older spelling of `reasoning` for Gemini and Claude (ADR 0047). */
  thinkingConfig?: ThinkingConfig;
  /** Older spelling of `reasoning` for the chat-completions providers (ADR 0047). */
  reasoningEffort?: string;
}

/**
 * Mirrors LlmAgentConfig (+ BaseAgentConfig) from Google ADK 2.2, whose names the YAML keeps.
 */
export interface AgentYamlConfig {
  // ── BaseAgentConfig ──
  /** Unique agent name. Must be a valid JS identifier. Cannot be "user". */
  name: string;
  /** One-line description used by other agents to decide when to delegate here. */
  description?: string;

  // ── LlmAgentConfig ──
  /** Gemini model identifier. Subagents inherit this if not set. */
  model: string;
  /** System prompt / persona. Maps to LlmAgentConfig.instruction. */
  instruction: string;
  /**
   * Global instruction applied to ALL agents in the tree.
   * Only the root agent's value takes effect.
   */
  globalInstruction?: string;
  /**
   * Named tools to attach to this agent — lib/toolRegistry.ts is the
   * authoritative name → tool map (e.g. "web_search", "web_extract").
   * Maps to LlmAgentConfig.tools[].
   */
  tools?: string[];
  /** Tools from `tools` that run only after a person approves the call (ADR 0028). */
  require_approval?: string[];
  /**
   * Whether conversation history is included in model requests.
   * "default" = stateful, "none" = stateless.
   * Maps to LlmAgentConfig.includeContents.
   */
  includeContents?: 'default' | 'none';
  /** Prevents LLM from transferring control back to parent agent. */
  disallowTransferToParent?: boolean;
  /** Prevents LLM from transferring control to peer agents. */
  disallowTransferToPeers?: boolean;
  /**
   * Saves final reply to session state under this key.
   * Useful for chaining agents.
   */
  outputKey?: string;
  /**
   * Model generation config (temperature, topP, safety, thinking, etc.)
   * Maps to LlmAgentConfig.generateContentConfig. In YAML a v1 spelling,
   * deprecated (ADR 0115): write `sampling`, `output` and `reasoning`. It
   * stays the engine form the loader hands downstream.
   */
  generateContentConfig?: GenerateContentConfig;
  /**
   * How hard the agent reasons: none | low | medium | high, or
   * { budget_tokens }. Cannot be combined with generateContentConfig's
   * thinkingConfig or reasoningEffort (ADR 0047).
   */
  reasoning?: ReasoningSetting;
  /**
   * Gemini's thinking payload, sent as written (ADR 0173): thinkingLevel,
   * thinkingBudget, includeThoughts. A gemini model only. The loader refuses
   * it beside `reasoning`; a config built in code that sets both runs on
   * this one.
   */
  thinkingConfig?: GeminiThinkingConfig;
  /**
   * Output schema for structured JSON responses.
   * Maps to LlmAgentConfig.outputSchema. In YAML a v1 spelling, deprecated
   * (ADR 0115): write `output.schema`. It stays the engine form.
   */
  outputSchema?: Record<string, unknown>;

  // ── YAML v2 (ADR 0115) ──
  /**
   * Sampling, provider-neutral (v2): replaces generateContentConfig's
   * temperature, topP, maxOutputTokens and stopSequences. The loader folds it
   * into generateContentConfig (lib/agentDialect.ts toEngineAgent), so a
   * loaded config never carries it. Cannot be combined with the v1 key it replaces.
   */
  sampling?: {
    temperature?: number;
    top_p?: number;
    max_output_tokens?: number;
    stop?: string[];
  };
  /**
   * Structured output (v2): `schema` replaces outputSchema, `mime` replaces
   * generateContentConfig.responseMimeType. Folded into those by the loader.
   */
  output?: {
    schema?: Record<string, unknown>;
    mime?: 'application/json' | 'text/plain';
  };
  /**
   * Which tools the model may call (v2, ADR 0117): `auto`, `none`,
   * `required`, or `{ name }` for one tool. Replaces
   * generateContentConfig.toolConfig.functionCallingConfig; folded into it
   * by the loader (lib/agentDialect.ts toEngineAgent).
   */
  tool_choice?: 'auto' | 'none' | 'required' | { name: string };
  /**
   * Per-provider instruction (v2), keyed by provider id (lib/models/providerMap.ts):
   * `instruction` replaces the agent's instruction, `instruction_append` is
   * appended after a blank line, for the provider of the model the agent runs
   * on. Applied at compile time, before the skills index; not for fallback_model.
   */
  model_overrides?: Partial<
    Record<'gemini' | 'anthropic' | 'openai' | 'xai' | 'moonshot' | 'deepseek' | 'typesafe' | 'ollama', { instruction?: string; instruction_append?: string }>
  >;

  // ── Melchizedek-internal ──
  mcp_server_url?: string;
  /** The MCP server's tools this agent may use; the rest are not exposed. */
  mcp_tools?: string[];
  /** The OAuth grant the MCP server takes (ADR 0112): each user's, or the server's own. */
  mcp_auth?: McpAuthConfig;
  /** How mcp_server_url is reached: auto (the default), streamable_http or sse (ADR 0124). */
  mcp_transport?: McpTransportKind;
  /** Several MCP servers, each with its tools, grant and transport (ADR 0124). Not with mcp_server_url. */
  mcp_servers?: McpServerConfig[];
  /** Answers when `model` fails provider-side, or its provider's circuit is open (ADR 0044). */
  fallback_model?: string;
  /**
   * Agent Skills (SKILL.md directories) this agent holds the way a coding
   * harness does: the index in its instruction, a skill read on demand, its
   * scripts run only after approval. lib/tools/skillToolset.ts.
   */
  skills?: SkillsConfig;
  /**
   * HTTP APIs this agent may call, each from an OpenAPI 3 spec file: one tool
   * per operation, the GET operations unless `operations` names others, auth
   * from environment variables. lib/tools/openapiTools.ts.
   */
  openapi?: OpenApiConfig[];
  /** `gemini`: the model's Python runs in Gemini's server-side sandbox (ADR 0033). Gemini models only. */
  code_execution?: 'gemini';
  /** How this agent's `run_code` tool behaves (ADR 0137): `attach` puts each run's code and result on the reply. Needs run_code in `tools`. */
  run_code?: { attach?: boolean };
  /** What the model is sent of a long conversation: masking and compaction, both on by default (ADR 0033, ADR 0152, ADR 0154), or `off`. */
  context?: ContextSetting;
  /** `task`: the agent works until it calls finish_task; its arguments are the node's output. Workflow nodes only. */
  mode?: 'task';
  /** Few-shot exchanges added to every request's instruction (ADK's ExampleTool). */
  examples?: ExampleConfig[];
  orchestration?: {
    role?: 'primary' | 'sub-agent';
    delegates?: string[];
  };
  /**
   * Static labels for the ledger (ADR 0141): each becomes `meta.agent.<key>`
   * on this agent's `agent.invoke` span. At most 32 keys; a credential-shaped
   * value is dropped at load with a warning.
   */
  metadata?: Metadata;
}

export interface SubagentYamlConfig extends Partial<AgentYamlConfig> {
  /** Required when used as AgentTool — orchestrator reads this to delegate. */
  name: string;
  description: string;
  yaml_reference?: string;
  /**
   * A REMOTE agent, reached over the A2A protocol: the base URL of an A2A
   * server (its agent card is read from `<url>/.well-known/agent-card.json`),
   * or the card URL itself. The subagent becomes a tool that sends the
   * orchestrator's request as an A2A message and returns the remote answer.
   * No model or instruction is needed — the remote agent has its own.
   * Credentials come from A2A_AGENT_TOKENS (host → bearer), never from YAML.
   * See lib/a2a/remoteAgent.ts.
   */
  a2a_agent_url?: string;
}

export type VariableMap = Record<string, string | number | boolean>;

export interface SyndicateYamlConfig {
  syndicate_name: string;
  /**
   * Where long-term memory is stored (ADR 0020): the syndicate name plus a
   * generated id, written once and never recomputed, so a rename does not
   * move memory. Syndicates that declare the same value share memory.
   */
  memory_namespace?: string;
  orchestrator: AgentYamlConfig;
  subagents: SubagentYamlConfig[];
  /**
   * Opts this syndicate into PLAN-DISPATCH orchestration: the orchestrator is
   * a tool-less classifier whose `outputSchema` names one route, and code runs
   * that subagent directly so its output is the answer — no relay turn.
   * Absent = classic DELEGATE mode (subagents as AgentTools).
   * See lib/dispatch.ts for the full contract.
   */
  dispatch?: DispatchConfig;
  /**
   * Self-correction (ADK's reflect-and-retry plugins), on by default:
   * `model_errors` retries a model reply ADK marks malformed (default 2),
   * `tool_errors` caps a tool's retries after it throws, with structured
   * guidance to the model (default 3). 0 turns either off. ADR 0034.
   */
  retries?: { model_errors?: number; tool_errors?: number };
  /**
   * Opts this syndicate into a WORKFLOW: a graph whose nodes are its agents
   * (plus join, map, tool and ask_user nodes) and whose edges say what runs
   * after what and on which route. The orchestrator is a node like any
   * other; nothing delegates. Cannot be combined with `dispatch`.
   * Contract: lib/workflow.ts.
   */
  workflow?: WorkflowConfig;
  /**
   * Opts this syndicate into SCRIPT orchestration (ADR 0137): one JavaScript
   * module, run in the engine's sandbox, calls the agents, the allowed tools
   * and a person as functions. Cannot be combined with `dispatch` or
   * `workflow`. Needs MELCHIZEDEK_CODE_SANDBOX=on. Contract: lib/script/.
   */
  script?: ScriptConfig;
  /** Optional default variable definitions for {{token}} interpolation. */
  variables?: VariableMap;
  /**
   * Static labels for the ledger (ADR 0141): each becomes `meta.<key>` on
   * every root span of a turn, so on its adk_turns row. At most 32 keys; a
   * credential-shaped value is dropped at load with a warning. A key named
   * here cannot be set by an A2A caller's request metadata.
   */
  metadata?: Metadata;
  /** Defines the persistence and semantic memory layer for the syndicate. */
  memory_system?: 'internal-only' | 'session-only' | 'long-term';
  /**
   * Post-answer guards by NAME (lib/guards/index.ts), run by the A2A server on
   * the answering turn's final text with that turn's tool results, before the
   * reply is published. Absent = none. Unknown names are warned and skipped.
   *
   * Guards declared by a NESTED `yaml_reference:` syndicate count too — see
   * `collectGuards`, which the server uses instead of reading this field
   * directly.
   */
  guards?: string[];
  /**
   * Domain rules appended to the shared fact-extraction prompt for THIS
   * syndicate only. The prompt is global (every long-term memory consumer
   * shares it), so anything domain-specific — "never store a market quote" —
   * belongs here rather than edited into the prompt itself.
   * Read by the A2A server at ingestion time; ignored without `long-term`.
   */
  memory_extraction_rules?: string;
  /** Extraction model for this syndicate's memory; default MEMORY_EXTRACTION_MODEL. */
  memory_extraction_model?: string;
  /** Standing queries preload_memory recalls beside the message's own, up to 2 records each (ADR 0156). */
  memory_preload_queries?: string[];
  /** Days facts in this syndicate's namespace are kept (needs memory_namespace). */
  memory_retention_days?: number;
  /** Optional hard limit on the turn's model calls, subagents included (LLM -> Tool cycles). */
  max_steps?: number;
  /** Delegated calls from one model step that run at once (ADR 0116). Default 4. */
  max_concurrency?: number;
  /**
   * The nested `yaml_reference:` syndicates this one reaches, raw, keyed by
   * reference: written by the registry publisher (`bundleReferences`) so a
   * registry version is versioned as a unit (ADR 0018 item 6). When present,
   * nested references load from here (`nestedLoader`), never from files.
   */
  bundled_references?: Record<string, Record<string, unknown>>;
  /** The decision files this syndicate and its nested ones name, keyed by reference, written by the publisher with the bundle above (lib/decisions/references.ts). */
  bundled_decisions?: Record<string, Record<string, unknown>>;
}

/**
 * Options for `loadSyndicate()`.
 */
export interface LoadSyndicateOptions {
  /** Variable bindings that resolve `{{token}}` placeholders in the YAML. */
  bindings?: VariableMap;
  /**
   * Direct property overrides applied after binding interpolation.
   */
  overrides?: Partial<SyndicateYamlConfig>;
  /**
   * Root directory the loader is jailed to. Resolution order:
   * this option → `MELCHIZEDEK_AGENTS_DIR` env → `<cwd>/config/agents`.
   * Lets a consumer repo keep its syndicates anywhere (the engine is a
   * package, not a place). NOTE: nested `yaml_reference:` loads made by
   * callers that don't thread options through resolve via env/default,
   * so a non-default root is best set process-wide via the env var.
   */
  agentsDir?: string;
  /**
   * Look a name up in `examples/` and `templates/` when it is not at the
   * agents root. Default true (the CLI, scripts and nested references rely
   * on it). The A2A server passes false for ids it was not told to serve:
   * a deployment whose own file is missing must fail, not silently answer
   * with the public example of the same name (ADR 0018).
   */
  shippedFallback?: boolean;
  /**
   * Where load-time warnings go (the deprecated v1 spellings of ADR 0115).
   * Default console.warn. A warning names the file and key paths, never a value.
   */
  onWarning?: (message: string) => void;
}

// ── Variable Injection (private) ──────────────────────────

const TOKEN_RE = /\{\{(\w+)\}\}/g;
const FULL_TOKEN_RE = /^\{\{(\w+)\}\}$/;

function interpolateString(
  value: string,
  vars: VariableMap,
): string | number | boolean {
  const fullMatch = value.match(FULL_TOKEN_RE);
  if (fullMatch) {
    const key = fullMatch[1];
    if (key in vars) return vars[key];
    return value;
  }
  return value.replace(TOKEN_RE, (_match, key) => {
    if (key in vars) return String(vars[key]);
    return _match;
  });
}

function interpolateDeep<T>(obj: T, vars: VariableMap): T {
  if (typeof obj === 'string') {
    return interpolateString(obj, vars) as unknown as T;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => interpolateDeep(item, vars)) as unknown as T;
  }
  if (obj !== null && typeof obj === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      result[key] = interpolateDeep(value, vars);
    }
    return result as T;
  }
  return obj;
}

function findUnresolvedTokens(obj: unknown): string[] {
  const tokens = new Set<string>();
  function walk(val: unknown): void {
    if (typeof val === 'string') {
      let m: RegExpExecArray | null;
      TOKEN_RE.lastIndex = 0;
      while ((m = TOKEN_RE.exec(val)) !== null) {
        tokens.add(m[1]);
      }
    } else if (Array.isArray(val)) {
      val.forEach(walk);
    } else if (val !== null && typeof val === 'object') {
      Object.values(val as Record<string, unknown>).forEach(walk);
    }
  }
  walk(obj);
  return [...tokens];
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Interpolate, then validate. Shared by the file and registry paths so a
 * syndicate means the same thing wherever it is stored.
 *
 * Validation runs on the INTERPOLATED value (before `variables` is stripped
 * and before caller overrides): a full-token `max_steps: "{{n}}"` is checked
 * as the number it resolved to, and a `{{token}}` inside a string is still a
 * string. A non-object document skips interpolation and fails validation
 * with a pointed message instead of a TypeError on `raw.variables`.
 */
function resolveAndValidate(
  raw: unknown,
  label: string,
  options: LoadSyndicateOptions,
): SyndicateYamlConfig {
  const { bindings = {}, overrides } = options;
  // A bundle holds other syndicates, raw: each is interpolated with its OWN
  // variables when it is loaded, so the parent's bindings must not touch it.
  // A decision takes no variables at all.
  const bundles: Record<string, unknown> = {};
  if (isPlainObject(raw)) {
    const rest = { ...raw };
    for (const key of ['bundled_references', 'bundled_decisions']) {
      if (!(key in rest)) continue;
      bundles[key] = rest[key];
      delete rest[key];
    }
    raw = rest;
  }
  const yamlVars = isPlainObject(raw) && isPlainObject(raw.variables)
    ? (raw.variables as VariableMap)
    : {};

  const merged: VariableMap = {
    ...defaultBindings(),
    ...yamlVars,
    ...bindings,
  };

  // A script's source is code, not a template: `{{` is JavaScript there, and the script reads `variables` itself (ADR 0137 item 5).
  const scriptSource = isPlainObject(raw) && isPlainObject(raw.script) && typeof raw.script.source === 'string' ? raw.script.source : undefined;
  let interpolated = isPlainObject(raw) ? interpolateDeep(raw, merged) : raw;
  if (scriptSource !== undefined && isPlainObject(interpolated) && isPlainObject(interpolated.script)) {
    interpolated = { ...interpolated, script: { ...interpolated.script, source: scriptSource } };
  }

  warnV1Spellings(interpolated, label, options.onWarning);

  const unresolved = findUnresolvedTokens(interpolated);
  if (unresolved.length > 0) {
    console.warn(
      `⚠ Unresolved template variables: ${unresolved.map((t) => `{{${t}}}`).join(', ')}`,
    );
  }

  const valid = validateSyndicateConfig(
    isPlainObject(interpolated) ? { ...interpolated, ...bundles } : interpolated,
    label,
  );
  const { variables: _stripped, ...clean } = valid;
  let config = withoutSecretMetadata(clean as SyndicateYamlConfig, label, options.onWarning);
  // The script reads the bound variables (ADR 0137 item 6): the YAML's, then the caller's bindings, as {{token}} resolves them.
  if (config.script) {
    const yamlBound = isPlainObject(interpolated) && isPlainObject(interpolated.variables) ? (interpolated.variables as VariableMap) : {};
    config = { ...config, script: { ...config.script, variables: { ...defaultBindings(), ...yamlBound, ...bindings } } };
  }

  if (overrides) {
    config = applyOverrides(config, overrides);
  }

  return config;
}

/**
 * `metadata:` with every credential-shaped value dropped (ADR 0141), on the
 * syndicate and on each agent, one warning per key naming the file and the
 * key path, never the value. A `{{token}}` that resolved to a key is caught
 * too: this runs on the interpolated config.
 */
function withoutSecretMetadata(config: SyndicateYamlConfig, label: string, onWarning: (message: string) => void = console.warn): SyndicateYamlConfig {
  const meta = dropSecretMetadata(config.metadata, `${label}: metadata`, onWarning);
  const agent = <T extends { name?: string; metadata?: Metadata }>(a: T, path: string): T => {
    const m = dropSecretMetadata(a.metadata, `${label}: ${path}.metadata`, onWarning);
    return m === a.metadata ? a : { ...a, metadata: m };
  };
  const orchestrator = agent(config.orchestrator, 'orchestrator');
  const subagents = (config.subagents ?? []).map((s, i) => agent(s, `subagents.${i}`));
  const changed = meta !== config.metadata || orchestrator !== config.orchestrator || subagents.some((s, i) => s !== config.subagents?.[i]);
  return changed ? { ...config, ...(meta ? { metadata: meta } : {}), orchestrator, subagents } : config;
}

/** Labels already warned about, so a server loading one file per request warns once per process. */
const warnedV1 = new Set<string>();

/**
 * One line per label when a file still uses the v1 spellings ADR 0115
 * deprecates. Key paths and the label only: never a value (a prompt, a key).
 */
function warnV1Spellings(raw: unknown, label: string, onWarning: (message: string) => void = console.warn): void {
  if (warnedV1.has(label)) return;
  const paths = v1SpellingsOf(raw);
  if (!paths.length) return;
  warnedV1.add(label);
  const fix = label.startsWith('registry:') || label.startsWith('bundled:')
    ? 'Run npx -y -p melchizedek-agents melchizedek-codemod on the file it was published from, and republish'
    : `Run npx -y -p melchizedek-agents melchizedek-codemod ${label} to rewrite them`;
  onWarning(`⚠ ${label}: generateContentConfig and outputSchema are v1 spellings, deprecated (ADR 0115): ${paths.join(', ')}. ${fix}.`);
}

function applyOverrides(
  config: SyndicateYamlConfig,
  overrides: Partial<SyndicateYamlConfig>,
): SyndicateYamlConfig {
  return { ...config, ...overrides };
}

/**
 * Bindings every load starts from, resolved at load time so date-anchored
 * prompts never ship a stale hardcoded date. YAML `variables` and caller
 * `bindings` both take precedence.
 */
function defaultBindings(): VariableMap {
  return {
    current_date: new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'America/New_York',
    }),
  };
}

// ── CLI Binding Parser ────────────────────────────────────

function coerce(raw: string): string | number | boolean {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const num = Number(raw);
  if (!isNaN(num) && raw !== '') return num;
  return raw;
}

/**
 * Parse CLI variable bindings into a VariableMap.
 *
 * Supports two formats:
 *   --bindings '{"focus_area": "AI Regulation", "headline_count": 10}'
 *   --bind key=value  (individual overrides, take priority over --bindings)
 */
export function parseCliBindings(argv: string[]): VariableMap {
  let vars: VariableMap = {};

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--bindings' && i + 1 < argv.length) {
      try {
        const parsed = JSON.parse(argv[i + 1]);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [key, val] of Object.entries(parsed)) {
            if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
              vars[key] = val;
            }
          }
        }
      } catch {
        console.warn(`⚠ Failed to parse --bindings JSON: ${argv[i + 1]}`);
      }
      i++;
      continue;
    }

    if (argv[i] === '--bind' && i + 1 < argv.length) {
      const pair = argv[i + 1];
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      const key = pair.slice(0, eq).trim();
      const raw = pair.slice(eq + 1).trim();
      vars[key] = coerce(raw);
      i++;
    }
  }
  return vars;
}

// ── Primary Entrypoint ────────────────────────────────────

/** Subdirectories of the agents root searched, in order, for a bare name. */
const SHIPPED_DIRS = ['examples', 'templates'] as const;

/**
 * Load and fully resolve a syndicate YAML definition.
 *
 * @param filename  YAML filename inside `config/agents/`. Production
 *   syndicates live at the root; the shipped starter-pack examples live in
 *   `config/agents/examples/` and the production templates in
 *   `config/agents/templates/`. A bare filename is resolved against the root
 *   first, then `examples/`, then `templates/`, so callers (and nested `yaml_reference`s) never
 *   need to know which side of the split a file is on.
 * @param options   Bindings and optional overrides
 *
 * @example
 * ```typescript
 * const config = loadSyndicate('syndicate.yaml', {
 *   bindings: { headline_count: 10 },
 *   overrides: { syndicate_name: 'Custom Council' },
 * });
 * ```
 */
/**
 * Every guard name declared anywhere in a syndicate, including by nested
 * `yaml_reference:` syndicates.
 *
 * The A2A server used to read `config.guards` directly, which meant guards were
 * honoured on exactly ONE composition: a top-level syndicate. Compose the same
 * syndicate as a sub-agent — `yaml_reference:`, the repo's own idiom, already
 * used across the shipped templates — and the compiler loads the nested config but never
 * looks at `guards`, and the server only ever consults the PARENT's list. The
 * nested syndicate's `guards: [science]` was dropped with no warning, because
 * `resolveGuards`' unknown-name path cannot fire on a list nobody read.
 *
 * A guard is a property of the syndicate that declared it, not of the position
 * it happens to occupy in a graph, so the union is what should run.
 */
export function collectGuards(
  config: SyndicateYamlConfig,
  loadNested: (file: string) => SyndicateYamlConfig = nestedLoader(config),
  seen = new Set<string>(),
): string[] {
  const names = new Set<string>(config.guards ?? []);
  for (const sub of config.subagents ?? []) {
    const ref = sub.yaml_reference;
    // Cycle guard: a syndicate that references itself, directly or through a
    // chain, would otherwise recurse until the stack gives out.
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    try {
      for (const name of collectGuards(loadNested(ref), loadNested, seen)) names.add(name);
    } catch {
      // A nested file that will not load is the graph compiler's error to
      // report, with its path and its reason. Collecting guard names must not
      // be the thing that fails first and buries it.
    }
  }
  return [...names];
}

export function loadSyndicate(
  filename: string,
  options: LoadSyndicateOptions = {},
): SyndicateYamlConfig {
  const { bindings = {}, overrides, onWarning } = options;
  const { raw, label, filePath } = readSyndicateFile(filename, options);
  return anchorSpecPaths(resolveAndValidate(raw, label, { bindings, overrides, onWarning }), path.dirname(filePath));
}

/**
 * An `openapi:` spec path is written relative to the syndicate file, so a
 * file copied with its specs keeps working from any working directory. A
 * definition from the registry has no file and resolves against the cwd.
 */
function anchorSpecPaths(config: SyndicateYamlConfig, dir: string): SyndicateYamlConfig {
  const anchor = (agent: { openapi?: OpenApiConfig[]; mcp_servers?: McpServerConfig[] } | undefined) => {
    for (const entry of agent?.openapi ?? []) if (!path.isAbsolute(entry.spec)) entry.spec = path.resolve(dir, entry.spec);
    // A stdio server's working directory, like a spec, is the YAML's (ADR 0132).
    for (const entry of agent?.mcp_servers ?? []) if (entry.cwd && !path.isAbsolute(entry.cwd)) entry.cwd = path.resolve(dir, entry.cwd);
  };
  anchor(config.orchestrator);
  for (const sub of config.subagents ?? []) anchor(sub);
  return config;
}

/**
 * Read one syndicate file, unparsed values and all, from the agents root (the
 * same jail and shipped-file fallback as `loadSyndicate`). `label` names the
 * file as the author knows it.
 */
export function readSyndicateFile(
  filename: string,
  options: Pick<LoadSyndicateOptions, 'agentsDir' | 'shippedFallback'> = {},
): { raw: unknown; label: string; filePath: string } {
  // Security: confine reads to the agents root. `filename` can originate from
  // a network-controlled path segment (see a2a_server dynamic routes), so we
  // must reject any value that resolves outside that root (e.g. "../../.env").
  // The root itself is trusted configuration: option → env → project manifest → cwd default (lib/project.ts).
  const agentsDir = resolveAgentsDir(options.agentsDir);
  let filePath = path.resolve(agentsDir, filename);
  if (filePath !== agentsDir && !filePath.startsWith(agentsDir + path.sep)) {
    throw new Error(`Invalid syndicate path: '${filename}' resolves outside the agents directory`);
  }
  // Shipped-file fallback: a name not found at the root is looked up in
  // examples/ (the starter pack), then templates/ (the production
  // templates), still inside the jail, so moving a YAML between them never
  // breaks a bare-id A2A route, an npm script, or a nested yaml_reference.
  if (!fs.existsSync(filePath) && options.shippedFallback !== false) {
    for (const dir of SHIPPED_DIRS) {
      const candidate = path.resolve(agentsDir, dir, filename);
      if (candidate.startsWith(agentsDir + path.sep) && fs.existsSync(candidate)) {
        filePath = candidate;
        break;
      }
    }
  }
  const fileContent = fs.readFileSync(filePath, 'utf-8');
  // Errors name the file as the author knows it (relative to the cwd when it
  // is under it), so a multi-file nested load says WHICH file is wrong.
  const rel = path.relative(process.cwd(), filePath);
  const label = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : filePath;
  return { raw: parse(fileContent), label, filePath };
}

/**
 * Every nested `yaml_reference:` a syndicate reaches, read raw from the agents
 * root and keyed by reference, for the registry publisher to store with it
 * (ADR 0018 item 6). Nested references of nested syndicates are included, in
 * the same flat map, once each. Each one is validated, so a bad nested file
 * fails the publish rather than the first request. Returns undefined when the
 * syndicate references nothing.
 */
export function bundleReferences(
  config: unknown,
  options: Pick<LoadSyndicateOptions, 'agentsDir'> = {},
): Record<string, Record<string, unknown>> | undefined {
  const bundle: Record<string, Record<string, unknown>> = {};
  const visit = (cfg: unknown) => {
    const subs = isPlainObject(cfg) && Array.isArray(cfg.subagents) ? cfg.subagents : [];
    for (const sub of subs) {
      const ref = isPlainObject(sub) && typeof sub.yaml_reference === 'string' ? sub.yaml_reference : undefined;
      if (!ref || Object.hasOwn(bundle, ref)) continue;
      const { raw, label } = readSyndicateFile(ref, options);
      if (!isPlainObject(raw)) throw new Error(`${label}: not a syndicate definition`);
      const { bundled_references: _ignored, bundled_decisions: _carried, ...nested } = raw;
      resolveAndValidate(nested, label, {}); // fail the publish, not the request
      bundle[ref] = nested;
      visit(nested);
    }
  };
  visit(config);
  return Object.keys(bundle).length ? bundle : undefined;
}

/**
 * How a syndicate's nested references load. A registry definition that
 * carries `bundled_references` resolves them from that bundle only, so the
 * version that named them is the version that runs (ADR 0018 item 6); a
 * reference missing from it is an error, not a fallback to a file that may
 * have changed since. Anything else loads from files, as `loadSyndicate`.
 */
export function nestedLoader(
  config: SyndicateYamlConfig,
  fromFiles: (ref: string) => SyndicateYamlConfig = (ref) => loadSyndicate(ref),
): (ref: string) => SyndicateYamlConfig {
  const bundle = config.bundled_references;
  if (!bundle) return fromFiles;
  return (ref) => {
    if (!Object.hasOwn(bundle, ref)) {
      throw new Error(`Nested syndicate '${ref}' is not in this definition's bundle; republish it so the bundle is complete.`);
    }
    return resolveAndValidate(structuredClone(bundle[ref]), `bundled:${ref}`, {});
  };
}

// ── Registry Validation (Step 7) ──────────────────────────

/**
 * Per-agent minimum check, predating lib/syndicateSchema.ts. Kept because the
 * public package exports it; the loaders now run the full
 * `validateSyndicateConfig`, which subsumes this (and names the key path).
 */
export function validateRegistryConfig(config: Record<string, any>): void {
  // Model parameters belong in generateContentConfig; a legacy `options`
  // block would otherwise be ignored without a word.
  if ('options' in config) {
    throw new Error(`[Validation Error] Legacy 'options' object found. Model parameters must reside in 'generateContentConfig'.`);
  }

  // A nested (yaml_reference) or remote (a2a_agent_url) agent brings its own
  // model and instruction.
  if (!config.name || (!config.yaml_reference && !config.a2a_agent_url && (!config.model || !config.instruction))) {
    throw new Error(`[Validation Error] Configuration fails validation against the syndicate schema: an agent needs a name, and a model and an instruction unless it is a yaml_reference or an a2a_agent_url.`);
  }
}

/**
 * Where registry rows are read from over a direct database connection
 * (DATABASE_URL): `postgresRegistryReader(pool)` in lib/registry.ts, which
 * postgresStorage supplies as `registry`.
 */
export interface RegistryReader {
  /** The active definition of `id`, or with `version` that stored version; undefined when there is none. */
  definition(id: string, version?: number): Promise<unknown>;
}

/**
 * Loads a syndicate configuration from the registry: through `registry`
 * (a direct Postgres connection) when given, else over the Supabase API.
 * @param registryId The document ID in the adk_agent_registry table; `<id>@<version>` loads one stored version
 * @param options Load options (bindings and overrides), and the reader
 */
export async function loadSyndicateFromRegistry(
  registryId: string,
  options: LoadSyndicateOptions & { registry?: RegistryReader } = {}
): Promise<SyndicateYamlConfig> {
  const { registry, ...loadOptions } = options;
  if (registry) {
    const pinnedRef = /^(.+)@(\d+)$/.exec(registryId);
    const definition = pinnedRef ? await registry.definition(pinnedRef[1]!, Number(pinnedRef[2])) : await registry.definition(registryId);
    if (definition === undefined || definition === null) throw new Error(`Registry document ${registryId} not found`);
    return resolveAndValidate(definition, `registry:${registryId}`, loadOptions);
  }
  if (!hasSupabaseCredentials()) {
    throw new Error('No registry to load from: set DATABASE_URL (a direct Postgres connection), or SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  }

  const supabaseUrl = process.env.SUPABASE_URL!;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const supabase = createClient(supabaseUrl, supabaseKey);

  // `<id>@<version>` loads one stored version (migration 0005), for trying a
  // version before activating it; a bare id loads the active definition.
  const pinned = /^(.+)@(\d+)$/.exec(registryId);
  const { data, error } = pinned
    ? await supabase
        .from('adk_agent_registry_versions')
        .select('yaml_content')
        .eq('id', pinned[1]!)
        .eq('version', Number(pinned[2]))
        .maybeSingle()
    : await supabase.from('adk_agent_registry').select('yaml_content').eq('id', registryId).single();

  if (error || !data) {
    throw new Error(`Registry document ${registryId} not found`);
  }

  // The registry row is the live copy of a file (published with scripts/registry.ts), so
  // it answers to the same schema; the label says where the bad copy lives.
  return resolveAndValidate(data.yaml_content, `registry:${registryId}`, loadOptions);
}


