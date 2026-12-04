/**
 * lib/models/capabilities.ts — what an agent keeps and loses on the path
 * its model will actually take.
 *
 * WHY this file exists:
 *   A model id is the whole routing decision, and some of what an agent
 *   declares only exists on one provider: Gemini grounding, xAI's x_search
 *   and Collections, the server-side web_search sentinel that every cloud
 *   adapter turns into its provider's native search. Until now the only
 *   defence against losing one was a one-time console.warn inside an
 *   adapter. This module states the loss BEFORE a request is made, per
 *   agent, on the RESOLVED transport (direct or gateway), so the doctor
 *   (lib/doctor.ts), the A2A startup log (lib/compile.ts) and the ledger
 *   (llm.capability.dropped) all say the same thing.
 *
 * It knows nothing about gateways beyond planTransport(); a future
 * transport that restores a native feature changes the table here, not
 * the callers.
 */

import { PROVIDERS } from './providerMap.ts';
import type { ProviderId } from './providerMap.ts';
import { gatewaySearch, planTransport } from './gateway.ts';
import type { TransportPlan } from './gateway.ts';
import { nativeSearchOn, PLATFORMS_FOR, platformFromEnv } from './endpoints.ts';
import type { Platform } from './endpoints.ts';
import { claudeGeneration, claudeUrlImagesOn } from './claudeModels.ts';
import { contextWindowOf } from './contextWindow.ts';
import { geminiMajorVersion } from './geminiState.ts';
import type { ReasoningSetting } from '../loadSyndicate.ts';

/** The platform a direct path uses (ADR 0023); a misconfigured one reads as direct here, the doctor reports it. */
function directPlatform(provider: ProviderId): Platform {
  try {
    return platformFromEnv(provider);
  } catch {
    return 'direct';
  }
}

/**
 * Server-side tool sentinels and the providers whose DIRECT adapter
 * honours them natively. Anything not listed is a client-side function
 * tool and travels on every path.
 */
export const SERVER_SIDE_TOOLS: Record<string, ProviderId[]> = {
  web_search: ['gemini', 'anthropic', 'openai', 'xai'],
  google_search: ['gemini'],
  url_context: ['gemini'],
  x_search: ['xai'],
  collections_search: ['xai'],
};

export interface CapabilityReport {
  model: string;
  provider: ProviderId;
  providerLabel: string;
  transport: TransportPlan['transport'];
  /** Gateway id when transport is 'gateway'. */
  gateway?: string;
  /** The cloud platform of a direct path (ADR 0023); absent on Ollama and the gateway. */
  platform?: Platform;
  /** On a gateway path with its search on: the gateway and engine that run web_search (ADR 0146). */
  gatewaySearch?: string;
  /** False when neither a direct key nor a gateway can serve this id. */
  funded: boolean;
  /** The env var that would fund the direct path. */
  keyEnv: string | null;
  /** Declared server-side tools this path runs natively. */
  native: string[];
  /** Declared server-side tools this path cannot run — they are omitted. */
  dropped: string[];
  /** Declared client-side tools; portable across every path. */
  portable: string[];
  /** The tokens the model's context holds (lib/models/contextWindow.ts); absent for a provider the table does not know. */
  contextWindow?: number;
}

export function describeCapabilities(
  model: string,
  tools: readonly string[] = [],
  opts: { callerKey?: boolean } = {},
): CapabilityReport {
  const plan = planTransport(model, opts);
  const platform = plan.transport === 'direct' && plan.provider !== 'ollama' ? directPlatform(plan.provider) : undefined;
  const native: string[] = [];
  const dropped: string[] = [];
  const portable: string[] = [];
  // A gateway runs a web search of its own for web_search and google_search (ADR 0146); the provider-only tools are still dropped.
  const search = plan.transport === 'gateway' && plan.gateway ? gatewaySearch(plan.gateway) : null;
  const gatewaySearchLabel = search && plan.gateway ? `${plan.gateway.id}:${search.engine ?? 'default'}` : undefined;
  for (const name of tools) {
    const providers = SERVER_SIDE_TOOLS[name];
    if (!providers) {
      portable.push(name);
    } else if (plan.transport === 'direct' && providers.includes(plan.provider) && nativeSearchOn(plan.provider, platform ?? 'direct')) {
      native.push(name);
    } else if (search && (name === 'web_search' || name === 'google_search')) {
      native.push(name);
    } else {
      dropped.push(name);
    }
  }
  return {
    model,
    provider: plan.provider,
    providerLabel: PROVIDERS[plan.provider].label,
    transport: plan.transport,
    ...(plan.gateway ? { gateway: plan.gateway.id } : {}),
    ...(gatewaySearchLabel ? { gatewaySearch: gatewaySearchLabel } : {}),
    ...(platform && platform !== 'direct' ? { platform } : {}),
    funded: plan.funded,
    keyEnv: plan.keyEnv,
    native,
    dropped,
    portable,
    ...(contextWindowOf(model) !== undefined ? { contextWindow: contextWindowOf(model) } : {}),
  };
}

/**
 * One line for a startup log, or undefined when there is nothing to say —
 * a funded direct path with no dropped tool is the quiet default.
 */
export function capabilitySummary(agentName: string, r: CapabilityReport): string | undefined {
  if (!r.funded) {
    return `${agentName}: ${r.model} has no route — set ${r.keyEnv ?? 'a provider key'} (or a MODEL_GATEWAY).`;
  }
  const via = r.transport === 'gateway' ? ` via gateway:${r.gateway}` : '';
  const searched = r.gatewaySearch && r.native.length ? ` (${r.native.join(', ')} by the gateway's search, ${r.gatewaySearch})` : '';
  if (r.dropped.length === 0) {
    return via ? `${agentName}: ${r.model}${via}${searched}.` : undefined;
  }
  const why =
    r.transport === 'gateway'
      ? r.gatewaySearch
        ? 'a gateway runs only its own web search'
        : "the gateway's search is off (MODEL_GATEWAY_SEARCH)"
      : r.provider === 'ollama'
        ? 'a local model has no native search'
        : r.platform
          ? `native search is not sent to ${r.providerLabel} on ${r.platform}`
          : `${r.providerLabel} has no native ${r.dropped.join('/')}`;
  return `${agentName}: ${r.model}${via}${searched} — dropped ${r.dropped.join(', ')} (${why}).`;
}

// ── The capability matrix (ADR 0019) ─────────────────────────────────────────
//
// "Multi-model" promises that any provider can run any role, orchestrators
// included. This table states, per resolved path (a direct provider, or the
// gateway transport), what an agent can rely on. Each cell describes what the
// ADAPTER SENDS, not how a given model behaves once it receives the request:
//
//   supported    the feature reaches the provider in its native form
//   degraded     it reaches the provider in a weaker form; `note` names the loss
//   unsupported  the adapter does not send it; `note` says what happens instead
//
// `evidence: 'test'` cells are asserted against the real outgoing request body
// in tests/capabilityMatrix.test.ts, so changing an adapter without changing
// its row fails a test. Every cell is `test`. The Gemini row is the engine's
// own GeminiAdapter (lib/models/geminiAdapter.ts), asserted on the real
// @google/genai client over a stubbed fetch (gate G3, ADR 0100). `'adk'`
// (a cell taken on trust from ADK's own Gemini) stays in the type because the
// type is published (`melchizedek-agents/models/*`); no cell uses it.

export const CAPABILITIES = [
  'delegation',
  'memory_tools',
  'structured_output',
  'structured_output_with_tools',
  'thinking_with_tools',
  'streaming',
  'vision',
  'native_search',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const CAPABILITY_LABELS: Record<Capability, string> = {
  delegation: 'delegation (subagents as tools)',
  memory_tools: 'memory tools (load_memory)',
  structured_output: 'structured output (outputSchema)',
  structured_output_with_tools: 'structured output beside tools (an outputSchema on an agent that calls tools or delegates)',
  thinking_with_tools: 'thinking with tool use',
  streaming: 'token streaming',
  vision: 'image input',
  native_search: 'native web search',
};

export type Support = 'supported' | 'degraded' | 'unsupported';

export interface CapabilityCell {
  support: Support;
  /** What is lost, or what happens instead. Present unless `supported` is the whole story. */
  note?: string;
  evidence: 'test' | 'adk';
}

/** Matrix rows: each direct provider, plus the gateway transport. */
export type MatrixRow = ProviderId | 'gateway';

const ok = (evidence: CapabilityCell['evidence'] = 'test', note?: string): CapabilityCell =>
  note ? { support: 'supported', note, evidence } : { support: 'supported', evidence };
const degraded = (note: string): CapabilityCell => ({ support: 'degraded', note, evidence: 'test' });
const unsupported = (note: string): CapabilityCell => ({ support: 'unsupported', note, evidence: 'test' });

const nativeSearch = (row: ProviderId): CapabilityCell =>
  SERVER_SIDE_TOOLS.web_search.includes(row)
    ? ok()
    : unsupported('no native search on this path; the web_search sentinel is dropped (use web_extract)');

const responsesReasoningNote = (ids: string): string =>
  `encrypted reasoning items are replayed verbatim within the turn's tool loop, with store: false (ADR 0050); ${ids}`;
const setModelResponseNote = (why: string): string =>
  `the schema travels as a set_model_response tool beside the agent's tools, so the model is asked, not held, to answer in it: the turn ends when it calls the tool, and its arguments are the answer (${why}; ADR 0109)`;
const CHAT_THINKING_NOTE =
  "reasoning: is the lever, sent as reasoning_effort in the model's word, a thinking budget as the level that covers it (ADR 0047); the reasoning is not carried between tool steps, so the model re-reasons each step";

export const CAPABILITY_MATRIX: Record<MatrixRow, Record<Capability, CapabilityCell>> = {
  gemini: {
    delegation: ok(),
    memory_tools: ok(),
    structured_output: ok(),
    structured_output_with_tools: degraded(
      setModelResponseNote('on the Gemini API; Gemini 2 and later on Vertex AI take responseJsonSchema beside the tools in one request'),
    ),
    thinking_with_tools: ok(),
    streaming: ok(),
    vision: ok(),
    native_search: nativeSearch('gemini'),
  },
  anthropic: {
    delegation: ok(),
    memory_tools: ok(),
    structured_output: ok(
      'test',
      'output_config.format (json_schema) from Opus 4.8, Sonnet 5 and Haiku 5.5 on; a forced tool call on Claude 4.6 and earlier and Opus 4.7, offered under tool_choice auto when thinking is on (ADR 0049)',
    ),
    structured_output_with_tools: ok(
      'test',
      'output_config.format beside the tools in one request from Opus 4.8, Sonnet 5 and Haiku 5.5 on; Claude 4.6 and earlier and Opus 4.7 get a set_model_response tool beside them (ADR 0109)',
    ),
    thinking_with_tools: ok(
      'test',
      "a thinking budget on Claude 4.6 and earlier, adaptive thinking with output_config.effort after (ADR 0049); signed thinking blocks are replayed verbatim within the turn's tool loop (ADR 0046), and where the model binds them to the conversation (Fable 5.1, Opus 5.5, Sonnet 5.5, Haiku 5.5) under drop_block, so a block whose history changed is dropped rather than rejected; with a budget, a step answering another model's tool call runs without thinking",
    ),
    streaming: ok(),
    vision: ok('test', 'user-turn images only'),
    native_search: nativeSearch('anthropic'),
  },
  openai: {
    delegation: ok(),
    memory_tools: ok(),
    structured_output: ok(),
    structured_output_with_tools: ok('test', 'text.format (strict json_schema) beside the tools in one request (ADR 0109)'),
    thinking_with_tools: ok('test', responsesReasoningNote('reasoning ids only (o-series, gpt-5*)')),
    streaming: ok(),
    vision: ok('test', 'user-turn images only'),
    native_search: nativeSearch('openai'),
  },
  xai: {
    delegation: ok(),
    memory_tools: ok(),
    structured_output: ok(),
    structured_output_with_tools: degraded(setModelResponseNote('the schema is not yet sent beside tools on xAI')),
    thinking_with_tools: ok('test', responsesReasoningNote('grok-4.5, grok-4.6 and grok-4.7; other grok ids re-reason each step')),
    streaming: ok(),
    vision: ok('test', 'user-turn images only'),
    native_search: nativeSearch('xai'),
  },
  moonshot: {
    delegation: ok(),
    memory_tools: ok(),
    structured_output: ok('test', 'strict json_schema; kimi-k2.6 is documented as unstable on complex schemas ($ref, oneOf)'),
    structured_output_with_tools: degraded(setModelResponseNote('the schema is not yet sent beside tools on Moonshot')),
    thinking_with_tools: ok(
      'test',
      "reasoning_content is sent back on the turn's tool-loop assistant messages for the same model (ADR 0046) on kimi-k3, kimi-k2.6 and kimi-k2.7-code; earlier turns' reasoning is not, which K3 and K2.7 Code also ask for; effort travels as reasoning_effort (K3) or a thinking switch (K2.x)",
    ),
    streaming: ok(),
    vision: ok('test', 'user-turn images only, sent as base64 (Moonshot takes no public image URLs)'),
    native_search: unsupported(
      "Moonshot's model-side $web_search retires 2026-10-20 and its successor is a REST call, not a request field; the web_search sentinel is dropped (use web_extract)",
    ),
  },
  deepseek: {
    delegation: ok(),
    memory_tools: ok(),
    structured_output: degraded(
      'JSON mode (response_format json_object), not a strict schema: the schema is asked for in the system message and the engine validates the reply',
    ),
    structured_output_with_tools: degraded(setModelResponseNote('DeepSeek takes JSON mode only, no strict schema')),
    thinking_with_tools: ok(
      'test',
      "reasoning_content is sent back on every assistant message of a request with tools, earlier turns included, as DeepSeek requires (else a 400): the same model's stored state, an empty string where none is stored (ADR 0046); effort travels as reasoning_effort beside a thinking switch",
    ),
    streaming: ok(),
    vision: ok('test', 'user-turn images only, sent as base64; deepseek-flash only (deepseek-v4-pro is text-only)'),
    native_search: unsupported(
      "DeepSeek's Search and Fetch are separate per-request REST APIs, not a chat request field; the web_search sentinel is dropped (use web_extract)",
    ),
  },
  typesafe: {
    delegation: unsupported('Jev is a decision model (lib/models/jevAdapter.ts): it calls no tool, so subagent tools are not sent; put a Jev agent at a leaf, or route to it from a chat model'),
    memory_tools: unsupported('Jev calls no tool; load_memory is not sent'),
    structured_output: ok('test', 'the output.schema IS the request: each property becomes a Jev question (boolean → noul, enum → choice, levelled integer → score) and the answer is the schema\'s object, with the raw probabilities under `jev`; a property Jev cannot decide fails before any call (TYPESAFE_SCHEMA_UNSUPPORTED)'),
    structured_output_with_tools: unsupported('no tools reach Jev; the schema is answered and the tools are dropped (llm.capability.dropped)'),
    thinking_with_tools: unsupported('Jev does not reason and calls no tool; reasoning: is ignored'),
    streaming: unsupported('one decision per call: the final is the only response'),
    vision: unsupported('image parts are dropped; Jev\'s image mode (box questions) is not used by this adapter'),
    native_search: unsupported('no native search on this path; the web_search sentinel is dropped'),
  },
  ollama: {
    delegation: ok(),
    memory_tools: ok(),
    structured_output: ok('test', 'json_schema, enforced by grammar-constrained decoding from Ollama 0.5.0 (an older server ignores it); not enforced on Ollama Cloud (ADR 0096)'),
    structured_output_with_tools: degraded(setModelResponseNote('grammar-constrained decoding to the schema would hold back the tool calls')),
    thinking_with_tools: degraded(CHAT_THINKING_NOTE),
    streaming: ok(),
    vision: ok('test', 'needs a vision model, e.g. ollama/qwen3-vl:8b'),
    native_search: nativeSearch('ollama'),
  },
  gateway: {
    delegation: ok(),
    memory_tools: ok(),
    structured_output: ok('test', 'strict json_schema; upstream support varies by model'),
    structured_output_with_tools: degraded(setModelResponseNote('upstream support for a schema beside tools varies by model')),
    thinking_with_tools: degraded(CHAT_THINKING_NOTE),
    streaming: ok(),
    vision: ok('test', 'upstream model must accept images'),
    native_search: degraded(
      "the gateway's own search runs for web_search on any model (ADR 0146): Vercel's server tool (exa by default; results folded into the context, the calls counted, no citations), OpenRouter's web plugin (the provider's native search where it has one, else Exa; citations kept as grounding); MODEL_GATEWAY_SEARCH names the engine or turns it off, and x_search and collections_search are dropped",
    ),
  },
};

/** The matrix cell for a model on the path it will actually take. */
export function capabilityOf(
  model: string,
  capability: Capability,
  opts: { callerKey?: boolean } = {},
): CapabilityCell & { row: MatrixRow } {
  const plan = planTransport(model, opts);
  // Jev keeps its own row on a gateway: the gateway's System One route sends the same request as TypeSafe's API.
  const row: MatrixRow = plan.transport === 'gateway' && plan.provider !== 'typesafe' ? 'gateway' : plan.provider;
  if (row !== 'gateway' && row !== 'ollama') {
    const cell = platformCell(row, directPlatform(row), capability);
    if (cell) return { row, ...cell };
  }
  return { row, ...CAPABILITY_MATRIX[row][capability] };
}

/**
 * The reasoning levels above `high` (ADR 0117), per row: what `reasoning:
 * xhigh` and `reasoning: max` reach the provider as. A level a model lacks
 * goes as its highest setting, and the request's `llm.request` span carries
 * `llm.reasoning.weakened` with the level asked for. Asserted against the
 * request bodies in tests/toolChoiceEffort.test.ts; the direct adapters read
 * lib/models/reasoning.ts effortCeiling.
 */
export const REASONING_ABOVE_HIGH: Readonly<Record<MatrixRow, string>> = {
  gemini:
    'xhigh as asked (thinkingLevel XHIGH) on gemini-4-hydrogen and gemini-4-neon, and max goes as XHIGH there, weakened; elsewhere xhigh and max go as thinkingLevel HIGH (a 16,384-token budget on Gemini 2.x), weakened. Gemini 4 cannot stop thinking: none and a budget of 0 go as LOW, weakened',
  anthropic:
    'output_config.effort xhigh and max as asked on the adaptive generations (Opus 4.7 and later, Sonnet 5 and later, Haiku 5.5); a 16,384-token budget, weakened, on Claude 4.6 and earlier',
  openai: 'xhigh as asked on GPT-5.2 and later, and max goes as xhigh there, weakened; high, weakened, on the o-series, GPT-5 and GPT-5.1',
  xai: 'xhigh as asked on grok-4.7, and max goes as xhigh there, weakened; high, weakened, on grok-4.5 and grok-4.6',
  moonshot: 'max as asked on kimi-k3, and xhigh rounds up to max; the K2 generation takes a thinking switch, which these leave on',
  deepseek: 'max as asked, and xhigh rounds up to max (DeepSeek has low | high | max), each beside thinking enabled',
  typesafe: 'no reasoning setting travels: Jev decides without reasoning, so every level is ignored',
  ollama: 'reasoning_effort high, weakened',
  gateway: 'reasoning_effort high, weakened, whatever the id: the words above high are not accepted across gateways',
};

/**
 * Whether an outputSchema goes in the same request as the agent's tools, as
 * the provider's own structured-output field, on the path `model` takes
 * (ADR 0109). True only where the `structured_output_with_tools` cell is
 * supported and the model's generation takes it: Claude from Opus 4.8,
 * Sonnet 5 and Haiku 5.5 on (`output_config.format`), every OpenAI id
 * (`text.format`), Gemini 2 and later on Vertex AI (`responseJsonSchema`).
 * Elsewhere the native loop declares set_model_response beside the tools
 * (lib/runtime/native/request.ts), which works on every path. A path that
 * cannot be planned (a malformed gateway setting) answers false, the form
 * that works everywhere.
 */
export function outputSchemaBesideTools(model: string, opts: { callerKey?: boolean } = {}): boolean {
  let cell: ReturnType<typeof capabilityOf>;
  try {
    cell = capabilityOf(model, 'structured_output_with_tools', opts);
  } catch {
    return false;
  }
  if (cell.support !== 'supported') return false;
  switch (cell.row) {
    case 'anthropic':
      return claudeGeneration(model).structuredOutput === 'output_format';
    case 'gemini':
      return geminiMajorVersion(model) >= 2;
    default:
      return true;
  }
}

/** What one agent's YAML asks of its model. */
export interface AgentNeedsInput {
  tools?: readonly string[];
  outputSchema?: unknown;
  generateContentConfig?: { thinkingConfig?: { thinkingBudget?: number; includeThoughts?: boolean } };
  /** The provider-neutral reasoning key (ADR 0047). */
  reasoning?: ReasoningSetting;
  /** The agent's own Gemini thinking payload (ADR 0173); it wins over `reasoning`. */
  thinkingConfig?: { thinkingLevel?: string; thinkingBudget?: number };
  /** True when this agent delegates to subagents through tools (DELEGATE mode). */
  delegates?: boolean;
}

export function requiredCapabilities(agent: AgentNeedsInput): Capability[] {
  const tools = agent.tools ?? [];
  const needs = new Set<Capability>();
  if (agent.delegates) needs.add('delegation');
  if (tools.includes('load_memory')) needs.add('memory_tools');
  if (agent.outputSchema) needs.add('structured_output');
  if (agent.outputSchema && (tools.length > 0 || agent.delegates)) needs.add('structured_output_with_tools');
  const thinking = agent.generateContentConfig?.thinkingConfig;
  const own = agent.thinkingConfig;
  const thinks =
    own !== undefined
      ? own.thinkingLevel !== 'MINIMAL' && own.thinkingBudget !== 0
      : agent.reasoning !== undefined
      ? agent.reasoning !== 'none' && !(typeof agent.reasoning === 'object' && agent.reasoning.budget_tokens === 0)
      : !!thinking && (thinking.thinkingBudget ?? 0) !== 0;
  if (thinks && (tools.length > 0 || agent.delegates)) needs.add('thinking_with_tools');
  if (tools.includes('web_search')) needs.add('native_search');
  return [...needs];
}

export interface CapabilityGap {
  capability: Capability;
  support: Exclude<Support, 'supported'>;
  row: MatrixRow;
  note?: string;
}

/** The capabilities an agent needs that its resolved path does not fully give it. */
export function capabilityGaps(
  model: string,
  agent: AgentNeedsInput,
  opts: { callerKey?: boolean } = {},
): CapabilityGap[] {
  const gaps: CapabilityGap[] = [];
  for (const capability of requiredCapabilities(agent)) {
    const cell = capabilityOf(model, capability, opts);
    if (cell.support === 'supported') continue;
    gaps.push({ capability, support: cell.support, row: cell.row, ...(cell.note ? { note: cell.note } : {}) });
  }
  return gaps;
}

// ── Cloud platforms (ADR 0023) ───────────────────────────────────────────────
//
// On Vertex AI, Bedrock and Azure OpenAI the adapter sends the same request
// as on the provider's own API (the vendor SDK's platform client speaks the
// same dialect), so every cell is the provider's row, except where the
// adapter deliberately sends less: native search, and Claude's URL images
// on Bedrock and Vertex AI, which take base64 images only (ADR 0049).

/** The cell that differs from the provider's row on a platform, or undefined. */
export function platformCell(provider: ProviderId, platform: Platform, capability: Capability): CapabilityCell | undefined {
  if (platform === 'direct') return undefined;
  if (capability === 'structured_output_with_tools' && provider === 'gemini' && platform === 'vertex') {
    return ok('test', 'responseJsonSchema beside the tools in one request on Gemini 2 and later; an earlier id gets set_model_response (ADR 0109)');
  }
  if (capability === 'vision' && provider === 'anthropic' && !claudeUrlImagesOn(platform)) {
    return degraded(`user-turn images inline (base64) only; an image given by URL is dropped, since ${PLATFORM_LABEL[platform]} takes no URL image source`);
  }
  if (capability !== 'native_search' || nativeSearchOn(provider, platform)) return undefined;
  return unsupported(`not sent on ${PLATFORM_LABEL[platform]}; the web_search sentinel is dropped (use web_extract)`);
}

const PLATFORM_LABEL: Record<Platform, string> = {
  direct: 'the provider API',
  vertex: 'Vertex AI',
  bedrock: 'Bedrock',
  azure: 'Azure OpenAI',
};

const SUPPORT_MARK: Record<Support, string> = { supported: '✓', degraded: '◐', unsupported: '✗' };

/** The matrix as a Markdown table plus notes, for documentation and the doctor. */
export function renderCapabilityMatrix(): string {
  const rows = Object.keys(CAPABILITY_MATRIX) as MatrixRow[];
  const label = (r: MatrixRow) => (r === 'gateway' ? 'Gateway (any id)' : PROVIDERS[r].label);
  const lines: string[] = [];
  lines.push(`| Capability | ${rows.map(label).join(' | ')} |`);
  lines.push(`|---|${rows.map(() => '---').join('|')}|`);
  const notes: string[] = [];
  for (const cap of CAPABILITIES) {
    const cells = rows.map((r) => {
      const cell = CAPABILITY_MATRIX[r][cap];
      if (!cell.note) return SUPPORT_MARK[cell.support];
      notes.push(`${label(r)} · ${CAPABILITY_LABELS[cap]}: ${cell.note}.`);
      return `${SUPPORT_MARK[cell.support]}${notes.length}`;
    });
    lines.push(`| ${CAPABILITY_LABELS[cap]} | ${cells.join(' | ')} |`);
  }
  lines.push('');
  lines.push('✓ supported · ◐ degraded · ✗ unsupported. Every cell is asserted against the request the adapter sends; the Gemini column is the engine\'s own Gemini adapter.');
  lines.push('');
  notes.forEach((n, i) => lines.push(`${i + 1}. ${n}`));
  lines.push('');
  lines.push('**Reasoning above high** (ADR 0117): what `reasoning: xhigh` and `reasoning: max` reach each path as. "Weakened" means the model\'s highest setting is sent and the span carries `llm.reasoning.weakened`.');
  lines.push('');
  lines.push('| Path | xhigh and max |');
  lines.push('|---|---|');
  for (const r of rows) lines.push(`| ${label(r)} | ${REASONING_ABOVE_HIGH[r]} |`);
  lines.push('');
  lines.push('**Cloud platforms** (ADR 0023): the same adapter and request as the provider\'s own API, except as listed. These paths are tested against mocks, not against the live clouds.');
  lines.push('');
  lines.push('| Path | Differs from the provider row |');
  lines.push('|---|---|');
  for (const provider of Object.keys(PLATFORMS_FOR) as ProviderId[]) {
    for (const platform of PLATFORMS_FOR[provider]) {
      if (platform === 'direct') continue;
      const diffs = CAPABILITIES.map((cap) => [cap, platformCell(provider, platform, cap)] as const)
        .filter(([, cell]) => cell)
        .map(([cap, cell]) => `${CAPABILITY_LABELS[cap]}: ${SUPPORT_MARK[cell!.support]} ${cell!.note ?? ''}`.trim());
      lines.push(`| ${PROVIDERS[provider].label} on ${PLATFORM_LABEL[platform]} | ${diffs.join('; ') || 'nothing'} |`);
    }
  }
  return lines.join('\n');
}
