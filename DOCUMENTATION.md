# melchizedek-agents — reference documentation

The framework in one sentence: **a syndicate is a YAML file describing an
agent graph; the engine compiles it into agents on its own loop, with
tools, sessions, and memory attached.** This document is the reference
for that file format and the machinery around it. For a guided first run,
see [`QUICKSTART.md`](./QUICKSTART.md).

## Contents

1. [Architecture](#1-architecture)
2. [The syndicate YAML](#2-the-syndicate-yaml)
3. [Tools](#3-tools)
4. [Sessions & long-term memory](#4-sessions--long-term-memory)
5. [Multi-model support](#5-multi-model-support)
6. [A2A service mode](#6-a2a-service-mode)
7. [Extending the framework](#7-extending-the-framework)
8. [Security notes](#8-security-notes)
9. [The knowledge bundle (wiki/)](#9-the-knowledge-bundle-wiki)

---

## 1. Architecture

```
config/agents/            YOUR syndicate definitions (the engine's input)
config/agents/examples/   the starter pack — shipped example syndicates
lib/loadSyndicate.ts      YAML → validated config (+ variable binding)
lib/dispatch.ts           plan-dispatch route resolution (§6)
lib/toolRegistry.ts       tool name → the engine's own Tool
lib/models/claudeAdapter.ts  Claude on the engine's model contract
lib/models/ollamaAdapter.ts  open-weight local adapter (Ollama, keyless)
lib/models/chatCompletionsAdapter.ts  the chat-completions wire on the model contract
lib/tools/mcpToolFactory.ts  MCP client: remote tools → the engine's own Tools
scripts/demo_mcp_server.ts   demo MCP server (library catalog, SSE)
lib/runtime/native/…      the native loop: steps, delegation, compaction, interrupts
lib/workflow/…            the workflow scheduler for `workflow:` syndicates
lib/decisions/…           decision files: load, validate, run (ADR 0174)
lib/script/…              the runner for `script:` syndicates: journal, replay, pause (ADR 0137)
lib/sandbox/…             the QuickJS code sandbox on a worker thread (run_code, script:)
lib/session/…             Supabase-backed session service
lib/memory/…              pgvector long-term memory service
lib/observability/…       OpenTelemetry run tracing
lib/runtime/syndicateTurn.ts  THE turn runner: every surface below calls it
lib/a2a/app.ts            the A2A server as a library (createA2AApp)
lib/a2a/remoteAgent.ts    A2A client: remote agents as subagents
scripts/syndicate_chat.ts CLI REPL / one-shot runner
scripts/a2a_server.ts     the A2A server bin (melchizedek-serve)
db/migrations/            the numbered schema migrations (sessions, memory, expiry, …)
db/hardening.sql          deny-by-default RLS for the Supabase tables
tests/agents.test.ts      compiles every shipped syndicate; opt-in live check
```

Execution flow: `loadSyndicate` reads and validates the YAML and binds
`{{variables}}` → the compiler builds each agent on the engine's own
loop, wiring subagents as delegation tools and tool names through the
registry → the loop runs the turn, calling each agent's model through its
adapter on the engine's model contract and persisting events to the
session service → on session end, the memory service distills the
transcript into tagged facts, embeds them (768-d), and stores them for
future recall.

The compiler (`lib/compile.ts`) first builds a runtime-neutral `AgentSpec`
per agent, and `lib/compileNative.ts` turns it into the native loop's
agent. The native runtime is the only runtime
([ADR 0107](./wiki/decisions/0107-release-1-0-0-removes-adk.md)): it owns the
loop, the model contract and its adapters, the tools, the sessions and
the workflow scheduler, and runs a single-agent, delegating,
plan-dispatch, `workflow:` or `script:` syndicate, `context:` compaction
([ADR 0078](./wiki/decisions/0078-native-compaction-ports-adk-compactor.md)),
`mode: task`, and pause and resume included
([ADR 0095](./wiki/decisions/0095-native-workflow-turn-drains-through-the-adk-reader.md)).
Two configurations it refuses with `UnsupportedOnRuntimeError` before any
model call: a `transformAgent` hook (it transformed ADK agents), and an
`ask_user` tool on a workflow node (use an `ask_user` node)
([ADR 0073](./wiki/decisions/0073-one-agent-spec-and-a-runtime-flag.md)).

1.0.0 removed Google ADK
([ADR 0045](./wiki/decisions/0045-own-runtime-behind-the-seam.md),
[ADR 0107](./wiki/decisions/0107-release-1-0-0-removes-adk.md)).
`MELCHIZEDEK_RUNTIME=native` (or `runtime: 'native'` on
`runSyndicateTurn`) changes nothing; `adk` throws `RuntimeRemovedError`,
naming 1.0.0, at the startup of the A2A server, the chat and the worker,
and from `runSyndicateTurn` before the session is touched; any other value
is a configuration error. The engine stores the same event JSON ADK wrote,
so a session written before 1.0.0 resumes, and `npx melchizedek-doctor`
prints the runtime in use and where the choice came from. Upgrading from
0.x: read the 1.0.0 "Breaking — read before upgrading" section of
[`CHANGELOG.md`](./CHANGELOG.md).

## 2. The syndicate YAML

Minimal complete example:

```yaml
syndicate_name: "My Council"
memory_system: "session-only"     # internal-only | session-only | long-term

# guards: [my_guard]              # [optional] post-answer guards, by name

variables:                        # bound into {{placeholders}} at load
  headline_count: 5               # current_date is injected automatically

orchestrator:
  name: "Conductor"
  model: "gemini-4-hydrogen"
  instruction: |
    You are the Conductor… (persona, objective, workflow contract)
  tools:
    - "google_search"             # names resolved via lib/toolRegistry.ts
  reasoning: medium               # none | low | medium | high, or { budget_tokens: 4096 }
  sampling:
    max_output_tokens: 4096

subagents:
  - name: "Researcher"
    description: "Use this subagent to… Pass it one focused query."
    model: "gemini-4-hydrogen"
    instruction: |
      You are the Researcher…
    tools: ["google_search"]
```

Field reference:

| Field | Where | Meaning |
|---|---|---|
| `syndicate_name` | root | Display name. On the CLI it also namespaces memory user keys; on the A2A server memory is keyed by the caller's silo across every long-term syndicate that server serves. |
| `memory_system` | root | `internal-only` (nothing persists — on the server too: its transcripts stay in process memory), `session-only` (transcript persists in Supabase), `long-term` (adds fact distillation + vector recall). |
| `metadata` | root, any agent | Static labels for the ledger ([ADR 0141](./wiki/decisions/0141-metadata-and-the-task-state-hook.md)): `{ key: value }` with string (at most 256 characters), number or boolean values, at most 32 keys, each key `[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}`. The syndicate's become `meta.<key>` on every root span of a turn, so on its `adk_turns.attributes` (`meta.tags: "a,b"` gives the turn tags); an agent's become `meta.agent.<key>` on its `agent.invoke` span. A value shaped like a key or token is dropped at load with a warning naming the key; string values pass through the telemetry redactor. An A2A caller can add keys of its own (§6, Headers) but never set one named here. |
| `variables` | root | Key/values bound into `{{placeholders}}` anywhere in instructions. `current_date` is always injected; CLI `--bind key=value` overrides. |
| `memory_extraction_rules` | root | Domain rules appended to the shared fact-extraction prompt for THIS syndicate only (requires `memory_system: "long-term"`). The extraction prompt is global — anything domain-specific belongs here, never edited into it. Unset, the prompt renders byte-identical to before the slot existed (§4). |
| `memory_extraction_model` | root | The model that distils this syndicate's turns into memory records (long-term only); any model id. Default: the deployment's `MEMORY_EXTRACTION_MODEL`. |
| `memory_retention_days` | root | Days a fact in this syndicate's namespace is kept; the server deletes older facts when it loads the syndicate and daily after. Requires `memory_namespace` (never applied to the shared default namespace). |
| `dispatch` | root | Switches the syndicate from DELEGATE to PLAN-DISPATCH routing (§6). `default_route` (required) names the fail-static subagent; `route_key` / `reason_key` name the router's JSON properties (defaults `route` / `reason`). Honoured by every surface (the CLI, the server, the worker, evals). |
| `workflow` | root | Switches the syndicate to a WORKFLOW (§6): a graph whose nodes are its agents plus declared `join`, `map`, `tool`, `decision` and `ask_user` nodes, and whose `edges` say what runs after what and on which route. The orchestrator is a node like any other; nothing delegates. Cannot be combined with `dispatch`. Contract: `lib/workflow.ts`; worked example: `examples/pipeline.yaml`. |
| `script` | root | Switches the syndicate to a SCRIPT ([ADR 0137](./wiki/decisions/0137-script-orchestration-and-sandboxed-code.md)): `source` is one JavaScript module, run in the engine's QuickJS sandbox, whose default export gets `{ message, transcript, variables, agent, tool, decide, askUser, parallel, now, random, log }` and returns the answer. `models` lists the models `agent(name, input, { model })` may move a call to; `tools` the registry tools `tool(name, args)` may run; `decisions` the decision files `decide(file, input)` may run. `askUser` pauses the turn; the next message replays the run's journal on the source it pinned. Needs `MELCHIZEDEK_CODE_SANDBOX=on`; cannot be combined with `dispatch` or `workflow`; the agents may not pause inside themselves (no `require_approval`, `ask_user` tool, local skill scripts or authorization_code grants). `{{token}}` does not touch `source`. |
| `retries` | root | Self-correction, on by default ([ADR 0034](./wiki/decisions/0034-self-correction.md)): `model_errors` (default 2) retries a model reply marked malformed (`MALFORMED_FUNCTION_CALL`) instead of failing the turn; `tool_errors` (default 3) answers a tool that threw with structured reflection guidance and caps its retries. `0` turns either off. Every retry is a model call under `max_steps`. |
| `guards` | root | Optional list of post-answer guard NAMES (`lib/guards/index.ts`). Each runs after the answering turn and before the reply publishes, receiving the final text plus every tool-result text of that turn, and rewrites in place rather than re-asking the model; its notes land in the `[STATUS]` stream. Guards declared by a syndicate reached through `yaml_reference:` count too — the server resolves the union via `collectGuards()`. Resolved by name, never by module path, so adding one is a deliberate act in code; **the published registry ships one, `science`** (citation checks for `research.yaml`); `registerGuard()` adds your own from code, and an unregistered name is warned about and skipped. |
| `name` / `model` / `instruction` | agent | The agent triple. Any Gemini id, `claude-*`, or `ollama/*` for open-weight local models (see §5). |
| `description` | subagent | **The delegation API.** The orchestrator reads this when deciding to hand off — write it like a function signature ("Use this subagent to…, pass it…"). |
| `tools` | agent | Names resolved by the tool registry (§3). Long-term memory agents add `preload_memory` / `load_memory`. |
| `run_code` | agent | With `run_code` in `tools`, the agent runs JavaScript in the engine's sandbox on any provider (`{ code, input? }` → `{ result, logs, error }`; no network, host, clock or randomness; needs `MELCHIZEDEK_CODE_SANDBOX=on`, [ADR 0137](./wiki/decisions/0137-script-orchestration-and-sandboxed-code.md)). `run_code: { attach: true }` puts each run's code and result on the reply as a `code_run` data part (`result.codeRuns`). |
| `emit_visual` | agent | With `emit_visual` in `tools`, the agent attaches a chart to its answer as a spec (`{ spec, caption? }`, type `line`, `bars` or `price`) that the client draws; the engine draws nothing. The turn result carries them as `result.visuals` (two at most). With `MELCHIZEDEK_A2UI_VISUALS=on` the A2A server publishes them as an `a2ui` artifact of A2UI v1.0 messages, only to a client whose message metadata declares a renderer for the engine's catalog ([ADR 0172](./wiki/decisions/0172-visuals-as-a2ui-artifacts.md)). |
| `reasoning` | agent | How hard the agent reasons, on any provider: `none`, `low`, `medium`, `high`, `xhigh`, `max`, or `{ budget_tokens: <int> }`. The compiler sends each provider the field it reads: a thinking level on Gemini 3, a thinking budget on Claude 4.6 and earlier (2,048 / 8,192 / 16,384 tokens for low / medium / high), adaptive thinking with that effort on later Claude models ([ADR 0049](./wiki/decisions/0049-claude-requests-by-model-generation.md)), an effort word on GPT, Grok, Kimi, DeepSeek (beside its thinking switch), Ollama and the gateway ([ADR 0047](./wiki/decisions/0047-provider-neutral-reasoning-key.md)). `xhigh` and `max` reach the models that take them (both on Claude from Opus 4.7 and Sonnet 5, `max` on Kimi K3, `xhigh` on GPT-5.2 and later and grok-4.7); elsewhere the model's highest setting is sent and the span carries `llm.reasoning.weakened` (`npm run doctor -- --matrix` lists each path, [ADR 0117](./wiki/decisions/0117-tool-choice-and-effort-above-high-in-v2.md)). Unset, each adapter keeps its own default. |
| `thinkingConfig` | agent | Gemini's own thinking payload, sent as written: `thinkingLevel` (`MINIMAL`, `LOW`, `MEDIUM`, `HIGH`, `XHIGH`), `thinkingBudget` (tokens; `0` off where the model allows it, `-1` dynamic) and `includeThoughts`. Nothing is mapped, added or held at the model's ceiling, so a level the model does not take reaches the API and is refused there, and the turn shows no thinking unless `includeThoughts: true` is written. A Gemini model only; a `fallback_model` reads the nearest `reasoning` level. Through a model gateway (`MODEL_GATEWAY`, a Gemini id with no Gemini key) the payload is not sent: the gateway gets the `reasoning` level it reads as. One of `reasoning` and `thinkingConfig` per agent: a file that sets both does not load, and a config built in code that sets both runs on `thinkingConfig` ([ADR 0173](./wiki/decisions/0173-agent-thinking-config-sent-as-written.md)). |
| `sampling` | agent | `{ temperature, top_p, max_output_tokens, stop }`, the fields the engine sends to every provider; each adapter sends the ones its API takes ([ADR 0115](./wiki/decisions/0115-yaml-schema-v2-provider-neutral-keys.md)). |
| `output` | agent | `{ schema, mime }`. `mime` is `application/json` (JSON mode, with or without a schema) or `text/plain` (the default). `schema` is the structured-JSON contract: the agent ends its turn on one JSON object matching it. An orchestrator may hold one beside its subagents: it delegates first, then answers in the schema itself. The schema travels in the provider's own structured-output field beside the tools on Claude from Opus 4.8, Sonnet 5 and Haiku 5.5, on OpenAI, and on Gemini 2+ through Vertex AI, and as a `set_model_response` tool elsewhere (the capability matrix's `structured_output_with_tools`, [ADR 0109](./wiki/decisions/0109-structured-output-beside-tools.md)). Worked example: `examples/structured_critic.yaml`. A leaf that holds the schema (`critic.yaml`) and plan-dispatch remain the choices when the answer should be a specialist's. |
| `model_overrides` | agent | A prompt nuance for one provider: keyed by `gemini`, `anthropic`, `openai`, `xai`, `moonshot`, `deepseek`, `typesafe` or `ollama`, each entry holds `instruction` (replaces the agent's instruction on that provider) or `instruction_append` (added after a blank line). The entry for the provider of the agent's `model` applies, before the skills index is appended; a `fallback_model` gets the primary's instruction. |
| `tool_choice` | agent | Which tools the model may call: `auto` (the default), `none`, `required` (some tool), or `{ name: <tool> }` (that tool). A provider that rejects forcing sends a weaker choice and marks the span `llm.tool_choice.weakened` ([ADR 0117](./wiki/decisions/0117-tool-choice-and-effort-above-high-in-v2.md)). |
| `generateContentConfig` / `outputSchema` | agent | The deprecated v1 spelling of `sampling`, `output.mime`, `reasoning` (as `thinkingConfig` / `reasoningEffort`), `tool_choice` (as `toolConfig.functionCallingConfig`) and `output.schema`. Both still load and behave the same; a load that finds either prints one deprecation line per file per process (`LoadSyndicateOptions.onWarning`, default `console.warn`), and a v2 key beside its v1 spelling on one agent is a load error. Only `toolConfig.functionCallingConfig.mode: VALIDATED` has no v2 form (Gemini's dynamic budget is `thinkingConfig.thinkingBudget: -1` on the agent); `topK`, `seed`, the penalties, `candidateCount`, `safetySettings` and `includeThoughts` reach no provider, and the codemod drops `includeThoughts`. `npx melchizedek-codemod [--check] <file|dir>` rewrites a v1 file to v2, comments kept ([ADR 0115](./wiki/decisions/0115-yaml-schema-v2-provider-neutral-keys.md)). |
| `yaml_reference` | subagent | Mount another syndicate file as a nested subagent. |
| `a2a_agent_url` | subagent | A REMOTE agent over A2A (§6): the orchestrator delegates to it with one `request` argument; in plan-dispatch it can be a route. No `model`/`instruction` — the remote agent has its own. Credentials come from `A2A_AGENT_TOKENS`, never YAML. |
| `max_steps` | root | Cap on model calls per turn, counted across every agent the turn reaches (orchestrator, subagents, nested syndicates). Exceeding it fails the turn with `STEP_LIMIT`. |
| `includeContents` / `outputKey` / `globalInstruction` / `disallowTransferToParent` / `disallowTransferToPeers` | agent | Passed through to the agent (spelled after ADK's `LlmAgent` fields). `includeContents: none` makes an agent see only the current message. |
| `fallback_model` | any agent | A model, ideally on another provider, that answers when this agent's model fails provider-side (5xx, 429, a connection reset, after its own retries) before producing any output, or while that provider's circuit is open: after `MODEL_BREAKER_THRESHOLD` consecutive provider failures (default 5; 0 disables) the provider is skipped for `MODEL_BREAKER_COOLDOWN_MS` (default 30 s). A 4xx and a canceled turn are never redirected, and a stream that already produced text is never replayed elsewhere ([ADR 0044](./wiki/decisions/0044-fallback-model-and-circuit-breaker.md)). |
| `mcp_tools` | subagent | The MCP server's tools this agent may use; any other tool the server lists is not exposed. `require_approval` may name them ([ADR 0041](./wiki/decisions/0041-tool-vendors-get-least-privilege.md)). |
| `mcp_auth` | subagent | Exactly one of `{ bearer_env: NAME }`, `{ header: { env: NAME, name: X-Api-Key } }` or `{ oauth2 }`. A static credential is read by name through the credential source, then the environment, at each request, and sent only to this server's own origin, over https (http only to a loopback host), bound by `MELCHIZEDEK_CREDENTIAL_HOSTS`, following no redirect off it; a header the HTTP layer or the transport sets (`Host`, `Content-Length`, …) is refused at load ([ADR 0163](./wiki/decisions/0163-a-remote-mcp-servers-static-credential-by-variable-name.md)). `{ oauth2 }`: the OAuth grant the MCP server takes, the same block as an OpenAPI `auth.oauth2`. `client_credentials` sends the server's own token; `authorization_code` sends each user's own token on their own connection (the consent pause asks for it) and needs `mcp_tools` ([ADR 0112](./wiki/decisions/0112-oauth-grants-declared-beside-the-tool.md)). With `client_registration: dynamic` and no client id or endpoints, the authorization server is discovered from the MCP server and this deployment registers itself as a client, every discovered host held to `MELCHIZEDEK_OAUTH_HOSTS` (ADR 0124). |
| `mcp_server_url` | subagent | Discover this subagent's tools from a remote MCP server at load time (§3). SSRF-guarded; `ALLOW_PRIVATE_MCP=true` permits localhost for development. |
| `mcp_transport` | subagent | How `mcp_server_url` is reached: `auto` (default: Streamable HTTP, falling back to the legacy SSE transport on the spec's signal), `streamable_http` or `sse` ([ADR 0124](./wiki/decisions/0124-mcp-client-streamable-http-several-servers-and-dynamic-registration.md)). |
| `mcp_servers` | any agent | Several MCP servers: a list of `{ name, url, tools, auth?, transport? }` (`auth` as `mcp_auth`), or for a local server `{ name, command, args?, env?, pass_env?, cwd?, tools }` started over stdio when `MELCHIZEDEK_STDIO_MCP` lists the command (ADR 0132). `tools` is required on each; a tool name on two servers, or shared with the agent's own tools, is refused at load. `require_approval` may name any server's tool. Not with `mcp_server_url` (ADR 0124). |
| `openapi` | any agent | HTTP APIs as tools, each from an OpenAPI 3 spec file (§3, OpenAPI tools): `spec`, and optionally `operations` (default: the GET operations only), `auth` (by variable name, through the credential source, then the environment), `base_url`, `prefix`. |
| `code_execution` | any Gemini agent | `"gemini"`: the model writes Python and Gemini runs it in Google's server-side sandbox, returning the output to the model; nothing runs on this host. For arithmetic, data and checks a model gets wrong in its head. Gemini models only ([ADR 0033](./wiki/decisions/0033-context-task-code.md)). |
| `context` | orchestrator | Compacts a long conversation: when the last request's prompt passed `compact_after_tokens`, earlier turns become one summary (written by `summary_model`, default the agent's own) and the last `keep_recent_events` stay verbatim. The full history stays stored; only what the model reads shrinks. The orchestrator of a delegate syndicate only: a dispatch route already reads a bounded projection, a workflow node sees only its input. |
| `mode` | workflow node | `"task"`: the agent works with its tools until it calls `finish_task`, whose arguments (matching its `output.schema`) become the node's output. Workflow nodes only. |
| `examples` | any agent | Few-shot exchanges, `[{ input, output }]` (up to 20), added to every request's instruction as a few-shot block, the one ADK's `ExampleTool` wrote (an Instruction tool, `lib/tools/examples.ts`); the model never calls it. Keeps worked examples out of the prose of `instruction`. |
| `skills` | any agent | Agent Skills (a directory of SKILL.md folders) the agent holds the way a coding harness does: every skill's name and description is appended to its instruction at compile time; `load_skill` reads one in full with the names of its files, `load_skill_resource` reads one file. `scripts: local` adds `run_skill_script`, which runs a skill's own scripts on this machine, each after a person approves (the `require_approval` pause), with PATH, HOME, the temp directory and the locale but none of the server's keys, plus the variable names listed under `env:` (or `secret_env:` for a secret-shaped name, ADR 0086), and stdout and stderr each cut at 20,000 characters; `tools:` names registry tools a skill's `allowed-tools` may unlock once loaded. Worked example: `examples/harness.yaml`; engine: `lib/tools/skillToolset.ts` over `lib/tools/skills/`. |

Validation happens at load: missing names, legacy option blocks, and
malformed agents fail with pointed errors before any model is called.
Tool names are deliberately *not* strictly validated — unknown names are
skipped with a warning at compile time.

## 3. Tools

Registered in `lib/toolRegistry.ts` — one map from YAML name to tool. A
**Contract** is the engine's own Tool (`lib/tools/tool.ts`), defined once
with `defineTool`; the native loop runs it as it is. An **Instruction
tool** is the engine's own too: it declares no function and only writes
into each request's instruction. A **server-side tool** is an own marker
(`lib/tools/nativeTools.ts`) that names the provider's tool and declares no
function, and every adapter recognises it by marker
([ADR 0062](./wiki/decisions/0062-server-side-tools-as-markers.md)):

| Name | Kind | Does |
|---|---|---|
| `web_search` | Provider-agnostic | Live web search via the agent model's NATIVE search: Gemini grounding, Anthropic `web_search` server tool, OpenAI Responses `web_search`, xAI Agent Tools `web_search`. On local `ollama/*` models, on `deepseek-*`, and on `kimi-*` (Moonshot's model-side search retires 2026-10-20; its successor is a REST API, not a request field), the tool is omitted with a one-time warning (keyless stays keyless). On grok-* agents, optional server-side domain filters via `XAI_WEB_SEARCH_ALLOWED_DOMAINS` / `_EXCLUDED_DOMAINS` in `.env` (max 5, mutually exclusive; xAI accepts no date bounds — those are `x_search`-only). Prefer this in new YAMLs. |
| `web_extract` | Contract | Deterministic page reading: fetches 1–5 agent-chosen URLs and returns clean page text (no LLM summarization). Keyless — works on every provider including local `ollama/*`. Per-page char budget (default 15k, `WEB_EXTRACT_CHAR_LIMIT`); long pages return a head+tail window with an `offset` continuation call served from a 15-minute cache. SSRF-guarded (http(s) only, private/link-local hosts refused, redirects re-checked). Block pages (bot checks, paywall stubs, JS shells) are detected code-side and returned as labeled `Error:` blocks, never as content. Pair with `web_search`: search to find, extract to read past the headline. |
| `x_search` | xAI-only | Live search over X (Twitter) posts via xAI Agent Tools. Self-gates to `grok-*` agents; a silent no-op on every other provider, so mixed-provider YAMLs stay safe. Optional server-side constraints in `.env`: `XAI_X_SEARCH_FROM_DATE`/`_TO_DATE` (inclusive `YYYY-MM-DD`) and `_ALLOWED_HANDLES`/`_EXCLUDED_HANDLES` (max 20, mutually exclusive — allowlist wins). |
| `x_api_search` | Contract | Post search over the X API, on any provider: a function tool the engine runs with `X_BEARER_TOKEN` (`lib/tools/xApiSearchTool.ts`). `X_API_MAX_RESULTS`, `X_API_IMAGE_MAX`, `X_API_DEFAULT_MIN_LIKES` and `X_API_EXPAND_QUOTED` tune it. |
| `collections_search` | xAI-only | Semantic search over xAI **Collections** — hosted document stores (PDFs/text/CSVs) uploaded at console.x.ai — server-side RAG with `collections://…` citations. Which collections: `XAI_COLLECTION_IDS` in `.env` (optional `XAI_COLLECTIONS_MAX_RESULTS`). Declared with no ids → omitted with a warning; non-xAI providers → silent no-op. |
| `url_context` | Gemini built-in | Gemini reads the pages at URLs in the conversation, server-side (Google fetches them, not this host). On any other provider it is a no-op the doctor reports as dropped; use `web_extract` there. |
| `google_search` | Gemini built-in | Live web search — Gemini agents only (legacy alias; use `web_search`). |
| `preload_memory` | Instruction tool | Silently injects similarity-matched facts into every request's instruction (ambient recall). The model never calls it. |
| `load_memory` | Contract | Explicit tool call to search the fact store (deliberate recall). Both memory tools read the caller's own silo only and send the model what ADK's tools of the same names sent ([ADR 0059](./wiki/decisions/0059-memory-on-the-engines-own-interfaces.md)). |
| `generate_image` | Contract | Calls the Gemini image model directly, saves the result under `outputs/`, returns the path. A function tool because binary `inlineData` cannot survive delegation, where a subagent returns only its final text. |
| `run_code` | Contract | JavaScript in the engine's sandbox, on any provider; needs `MELCHIZEDEK_CODE_SANDBOX=on` (§2, `run_code`). |
| `emit_visual` | Contract | Attaches a chart spec to the answer for the client to draw (§2, `emit_visual`). |
| `search_literature` / `search_preprints` / `search_trials` / `resolve_identifier` / `cited_by` / `survey_field` / `check_retraction` | Contract | Clinical and literature sources (`lib/tools/scienceTools.ts`; see `research.yaml`). |
| `wiki_*` | Contract | Search, read and write an OKF knowledge bundle (`lib/tools/wikiTools.ts`; [`wiki/tools/wiki-tools.md`](./wiki/tools/wiki-tools.md)). |
| `inspect_image` | Contract | **Blind visual inventory** of a file under `outputs/`: subjects with exact counts, composition, light, palette, medium cues, artifacts — zero quality judgments. Its signature accepts *only* a file path, so an orchestrator cannot leak expectations into the observation (see `image_production.yaml`). |
| `task_add` / `task_list` / `task_get` / `task_update` | Contract | A to-do list and job queue. Default: a single-user JSON file (`MELCHIZEDEK_TASKS_FILE`, default `outputs/tasks.json`), so every caller of a shared endpoint shares one list. With `DATABASE_URL` (migration 0009) each caller has its own list, scoped by the caller's scope key, and any number of workers take jobs safely. |
| `ask_user` | Contract, long-running | Asks the person one question (optionally with `options`) and ends the turn `input-required`; the next message on the conversation is the call's result. Any agent but a workflow node's; inside a delegated subagent the question reaches the person with the agent path (§6, Questions). |
| `task_queue` | Contract | Queues a background job (a self-contained instruction). The tool only writes the queue; `npm run assistant:worker` (`melchizedek-worker`) claims each job, runs it through one agent compiled from YAML (default: the Assistant's Worker), and writes the result back for `task_get`. `--once` drains and exits, for cron. A run is durable (ADR 0113): it is checkpointed beside the job at every step boundary (migration 0014 on Postgres), a job claimed again resumes from its last checkpoint (inside a dispatch route too, ADR 0121), a checkpoint above `MELCHIZEDEK_CHECKPOINT_MAX_BYTES` (default 5 MiB of JSON; `TaskBackendOptions.checkpointMaxBytes`, `postgresStorage({ taskQueue })`) is skipped and the previous one kept, SIGTERM re-queues the job in hand, and `task_update` can cancel a running job. Every worker write is bound to one claim (ADR 0157, migration 0025 on Postgres): a worker whose lease ran out or whose job was taken stops its run and writes nothing, and `finish` answers `accepted` or `lost`. On Postgres the view `melchizedek_task_queue` (migration 0018) lists every job with `attempts`, `retries`, `dead_lettered`, `last_error`, its lease and checkpoint, and `postgresStorage().retryTask(owner, id)` queues a failed or cancelled job again. |

**MCP tools** are the exception to the registry: a subagent with
`mcp_server_url:` (or several servers under `mcp_servers:`) in its YAML
gets its tools from remote MCP servers at load time.
`lib/tools/mcpToolFactory.ts` dials each server over Streamable HTTP,
falling back to the legacy SSE transport when the server answers with
the spec's signal, lists its tools, and makes each one an own Tool (`loadMcpTools`) — the
agent's reach is decided by the server, not compiled in.
`config/agents/examples/connectors.yaml` reaches two servers at once
and shows, commented, an official remote server with dynamic client
registration. `config/agents/examples/librarian.yaml` plus the demo catalog server
(`npm run mcp:demo`, `scripts/demo_mcp_server.ts`) are the worked
example: read tools *and* write tools, so the agent demonstrably
modifies data on the far side of the protocol. The factory refuses
loopback/private hosts unless `ALLOW_PRIVATE_MCP=true` (SSRF guard);
treat any remote MCP server as an untrusted tool vendor whose results
are data, never instructions.

A local MCP server is an `mcp_servers` entry with `command` instead of
`url`, started over stdio (ADR 0132):

```yaml
mcp_servers:
  - name: github
    command: npx
    args: ["-y", "@modelcontextprotocol/server-github"]
    pass_env: [GITHUB_PERSONAL_ACCESS_TOKEN]   # copied by name; never a value here
    tools: [search_issues, get_issue]
```

It runs only when the operator lists the exact command,
`MELCHIZEDEK_STDIO_MCP=npx`. The child sees a minimal environment plus
the `pass_env` names and the non-secret `env` values, nothing else of the
engine's. One process serves every turn and is restarted if it exits.

**OpenAPI tools** turn any HTTP API with an OpenAPI 3 spec into an
agent's tools, with no tool code (`lib/tools/openapiTools.ts`, on the
engine's own parser and caller in `lib/tools/openapi/`;
[ADR 0032](./wiki/decisions/0032-openapi-tools.md),
[ADR 0067](./wiki/decisions/0067-openapi-calls-on-the-engines-own-caller.md)):

```yaml
orchestrator:
  name: Forecaster
  openapi:
    - spec: "specs/open-meteo-forecast.json"     # relative to this YAML file
      operations: [getForecast]                  # omitted: every GET operation
      auth: { api_key: { env: "WEATHER_KEY", in: "header", name: "X-Api-Key" } }
      # base_url: overrides servers[0].url · prefix: keeps two APIs apart
```

One tool per operation, named from its `operationId` in snake_case
(`getForecast` → `get_forecast`; no `operationId`: path and method), with
the parameters and request body as its arguments and the operation's
`summary` as the description the model reads. Exposure is deliberate:
without `operations`, only GET operations become tools, so anything that
writes is exposed only by naming it, and a named operation can be listed
under `require_approval` (as written under `operations`) so a person
approves each call. `auth` names an environment variable, never a value
(`bearer_env`, or `api_key` with `in: header | query` and `name`), or
declares an OAuth grant (`oauth2`: `provider`, `grant: authorization_code |
client_credentials`, `authorization_url`, `token_url`, `client_id` or
`client_id_env`, `client_secret_env`, `scopes`), whose token each call
fetches: the run's user's own through the consent pause, or the server's own
from the token endpoint ([ADR 0112](./wiki/decisions/0112-oauth-grants-declared-beside-the-tool.md)).
`oauthClientsFor(configs)` (`melchizedek-agents/tools/oauthTools`) builds the
consent step's clients from the same YAML, and `npm run doctor` lists every
tool that needs a grant. The hosts a grant's token goes to must be ones the
operator binds to its provider (`MELCHIZEDEK_OAUTH_HOSTS`, [ADR 0114](./wiki/decisions/0114-oauth-tokens-go-only-to-hosts-the-operator-binds.md));
with no allowlist, `authorization_code` is refused. Every variable an `auth`
names is read through the credential source an embedding application sets
(`setCredentialSource`, by the variable's name), then the environment
([ADR 0133](./wiki/decisions/0133-credential-source-by-variable-name.md),
[ADR 0161](./wiki/decisions/0161-tool-credentials-read-through-the-credential-source.md)):
a `bearer_env` or `api_key` value at compile and again before each call, an
`oauth2` block's client id and secret at compile. An unset variable fails the compile, and so does one of the framework's own settings
(the database URL, a provider key, an `A2A_` secret: anything `.env.example`
documents), since the YAML chooses the host it goes to.
`OPENAPI_CREDENTIAL_ENVS`, when set, is the exact list of variables an `auth`
may name. `MELCHIZEDEK_CREDENTIAL_HOSTS` binds each such variable to the hosts
its value may reach (`TRACKER_TOKEN=api.tracker.example.com;…`, or
`createA2AApp({ credentialHosts })`, [ADR 0122](./wiki/decisions/0122-static-credentials-go-only-to-hosts-the-operator-binds.md)):
unset, a credential goes where the YAML says and the server and the doctor
name it as unbound; set, it is the whole list, checked when a syndicate
loads, when it compiles and before each call. A refused or unset variable fails the compile, and a static token is applied to the request,
never stored in session state. Every server must be http(s) and pass the
SSRF guard: its literal rules when the agent compiles, the full check with
DNS before each call; `ALLOW_PRIVATE_OPENAPI=true` permits private hosts for
local development. Redirects are followed one hop at a time, each hop held
to the guard, and a hop to another origin carries no credential. A
credential's value never appears in an error the model reads. Only OpenAPI
3.x specs are read. A response over 20,000 characters is cut and says so; a
network failure comes back to the model as an error. Specs are files, never
URLs: save the spec beside the YAML and review it like code (trim it to the
operations the agent needs, and write each `summary` for the model). Worked
example: `config/agents/examples/weather.yaml`, two keyless Open-Meteo specs
in `examples/specs/`.

A program that shows an API before an agent uses it reads the spec with the
engine's own parser: `parseOpenApiSpec(text, 'yaml' | 'json', { source,
prefix })` from `melchizedek-agents/openapi` (or the main entry) returns
each operation as the tool it becomes (`name`, `method`, `path`, `baseUrl`,
`summary`, `description`, `parameters`, and `readOnly`, true for a GET:
what an entry without `operations` exposes, `isReadOperation`). It reads no
network: before fetching a spec from a URL, run the engine's SSRF check,
`checkHost(hostname)` from `melchizedek-agents/net` (or the main entry),
which answers null or the reason the host is refused
([ADR 0162](./wiki/decisions/0162-the-openapi-parser-and-the-host-check-are-stated-entries.md)).

> **Schema dialects, handled for you.** The factory emits Gemini-style
> UPPERCASE schema types (`'OBJECT'`, `'STRING'`, …), the `@google/genai`
> dialect; every non-Gemini adapter normalizes them back to
> standard lowercase JSON-Schema at request-build time
> (`lib/models/schemaNormalize.ts`). MCP tools therefore work on any
> provider's agents — Gemini, Claude, GPT, Grok, Kimi, or DeepSeek (never
> Jev, which calls no tool).

## 4. Sessions & long-term memory

Two Supabase tables carry the two kinds of remembering:

- **`adk_sessions`** — the running transcript (events + state), so a
  conversation survives process restarts.
- **`adk_memory_facts`** — distilled structured records: each carries
  its 768-d embedding plus the date it is about, the source who asserted
  it, active/superseded status, and entity index keys. Written at
  session end (`exit`, SIGINT, or one-shot completion), keyed per
  syndicate + user. Corrections supersede old rows (kept as linked
  history); recall is cosine similarity re-ranked by keys and dates.
  Full pipeline: [`lib/memory/README.md`](./lib/memory/README.md).

Install both, with their indexes, the recall function and the nightly
session expiry, from the numbered migrations:

```bash
npx melchizedek-db print     # paste into the Supabase SQL Editor (clone: npm run db -- print)
npx melchizedek-db apply     # or apply with psql, DATABASE_URL set
npx melchizedek-db status    # schema version, hardening, session counts
```

That runs the migrations in [`db/migrations/`](./db/migrations/) and then
[`db/hardening.sql`](./db/hardening.sql). Both are idempotent, so re-running
them is also the upgrade path from any earlier layout. `apply` runs the whole
install as one transaction under an advisory lock: if any statement fails,
nothing is changed, and two applies started together run one after the other.
Rolling back a migration that succeeded is a restore from backup (§6), since
the migrations only move forward.

The same install runs on plain Postgres without Supabase's `anon` and
`authenticated` roles (the hardening skips the revokes by role name there), and
on embedded Postgres: an application can run PGlite with pgvector in-process,
serve it with pglite-socket, and pass `postgresStorage({ connectionString,
turnLock: inProcessTurnLock() })`. Every connection to PGlite shares one
session, so the default advisory turn lock would exclude nothing; one process
owns the data directory (ADR 0130).

The tables go in the `public` schema by default. To keep them out of reach of
a REST layer (Supabase exposes `public`), install into a private schema and
run the server with the same setting:

```bash
MELCHIZEDEK_DB_SCHEMA=melchizedek npx melchizedek-db apply   # or: apply --schema melchizedek
MELCHIZEDEK_DB_SCHEMA=melchizedek DATABASE_URL=... npx melchizedek-serve
```

A private schema needs `DATABASE_URL` (the pg driver); supabase-js storage
reaches only exposed schemas, so the server refuses that combination. Moving an
existing `public` install is a data migration, not a setting: keep `public`
there.

The install already includes the hardening (RLS deny-by-default; see §8).
[`db/memory_v2.sql`](./db/memory_v2.sql) is only for a database that
predates the numbered migrations. `npm run db:purge` clears both
tables; for per-record inspection and hand-clearing, `npm run memory`
(`scripts/memory_admin.ts`) lists silos, groups likely restatements
(`--dupes`), and deletes chosen records — a dry run unless `--yes`, with
every delete scoped to its `--silo`. Cleanup means DELETE, not
`status='superseded'`: `match_memory_facts` filters on `user_key` alone
and applies status afterwards in the re-rank, so a retired row still
consumes a candidate slot (see `lib/memory/README.md`).

**Ingestion is incremental, and dedup is semantic.** A stateless service
(the A2A server, §6) ingests after *every* completed task with the whole
session — so an N-turn conversation would be distilled N times over a
growing transcript, and byte-equality dedup never catches it because the
extraction model rephrases on each pass. Two mechanisms in
`lib/memory/supabaseMemoryService.ts` prevent the store from filling
with restatements:

- A per-session **processed marker** (`eventsToIngest`) distils only the
  turns added since the last ingestion. It is stored in
  `melchizedek_memory_ingest` (migration 0007) and advances in the same
  transaction as the facts (`melchizedek_memory_commit`, which also retires
  superseded rows), so a restart re-extracts nothing and a failure leaves
  facts, supersessions and marker as they were. A custom store without the
  commit keeps the marker in process memory.
- At boot the server compares the embedding column's size
  (`melchizedek_memory_dimensions()`) with the configured embedder and
  refuses a mismatch: changing the embedding model is a re-embed, never a
  dropped table.
- A **similarity probe** before each insert (`isSemanticDuplicate`,
  `MEMORY_DEDUP_SIMILARITY = 0.93`) drops restatements, reusing the same
  `match_memory_facts` RPC the supersession path calls. It requires the
  same tag — an `[EPISODE]` about a topic must never suppress the
  `[FACT]` it mentions — and retired rows never suppress a new one. A
  probe that errors **fails open and stores**: a duplicate costs a
  shortlist slot, a lost fact costs the user something they said.

**Per-consumer extraction rules.** The fact-extraction prompt is shared
by every long-term consumer, so domain rules arrive through the
`memory_extraction_rules` field on the syndicate (§2) rather than being
edited into the prompt. It fills a `{domain_rules}` slot that renders
empty when unset — a syndicate declaring none gets byte-identical
behaviour to before the slot existed. Use it to say what is worth
remembering in your domain: what the user asserted, decided, or
committed to is usually worth storing; a value that goes stale on its
own usually is not, because a stored copy can never be used, only crowd
out records that can. `config/agents/syndicateSchema.yaml` shows the
shape.

A memory store is a PII store: key facts to users, honor deletion, set
retention deliberately. Vectorization is not anonymization — the
plain-text fact sits beside its embedding.

## 5. Multi-model support

The agent's `model:` id names its provider, and the framework routes
accordingly — model optionality is a single YAML line per agent:

| Model id | Provider | Adapter | Key | Native `web_search` |
|---|---|---|---|---|
| `gemini-*` | Google Gemini | `lib/models/geminiAdapter.ts` (`@google/genai`) | `GOOGLE_GENAI_API_KEY` | ✅ grounding |
| `claude-*` | Anthropic | `lib/models/claudeAdapter.ts` (Messages API) | `ANTHROPIC_API_KEY` | ✅ server tool |
| `gpt-*`, o-series | OpenAI | `lib/models/gptAdapter.ts` (Responses API) | `OPENAI_API_KEY` | ✅ web_search tool |
| `grok-*` | xAI | `lib/models/grokAdapter.ts` (Responses API) | `XAI_API_KEY` | ✅ Agent Tools search |
| `kimi-*` | Moonshot AI (Kimi) | `lib/models/kimiAdapter.ts` (chat completions) | `MOONSHOT_API_KEY` | ⚠ omitted + warning |
| `deepseek-*` | DeepSeek | `lib/models/deepseekAdapter.ts` (chat completions) | `DEEPSEEK_API_KEY` | ⚠ omitted + warning |
| `jev-*` | TypeSafe (Jev, a decision model) | `lib/models/jevAdapter.ts` (System One) | `TYPESAFE_API_KEY` | ✗ no tools at all |
| `ollama/*` | Local Ollama | `lib/models/ollamaAdapter.ts` (chat completions) | none | ⚠ omitted + warning |
| *any cloud id whose direct key is absent, or every cloud id under `MODEL_GATEWAY_PREFER=gateway`* | the id's own provider, via a gateway | `lib/models/gatewayAdapter.ts` (chat completions; `jev-*` keeps `JevAdapter` on the gateway's System One route) | `MODEL_GATEWAY` + `MODEL_GATEWAY_API_KEY` | ◐ the gateway's own search (`MODEL_GATEWAY_SEARCH`) |

The xAI adapter carries the deepest capability surface: `grok-4.5`,
`grok-4.6` and `grok-4.7` requests pin `reasoning.effort: "medium"` (`lib/config.ts`), SSE
streaming works end-to-end (`streaming: true` on `runSyndicateTurn` —
partial delta events stream, one aggregated event persists with usage),
structured outputs ride `output.schema` → `text.format`, and two
xAI-only tools — `x_search` and `collections_search` (§3) — turn on
live X search and hosted-document RAG. All verified live on grok-4.5.

**Moonshot AI (Kimi).** `kimi-*` ids route to `KimiAdapter`
(`lib/models/kimiAdapter.ts`, on the chat-completions base), against `https://api.moonshot.ai/v1`
(`MOONSHOT_BASE_URL` for a proxy). Get a key at platform.moonshot.ai; the
`.cn` console serves mainland China. The family (USD per 1M tokens, October
2026): `kimi-k3`, the flagship — 2.8T-parameter open-weight MoE, 1M context,
vision, always-on thinking, $3 in / $0.30 cache hit / $15 out; `kimi-k2.6`,
the cheaper general tier (256K, vision, thinking switchable, $0.95 / $4);
`kimi-k2.7-code` and `kimi-k2.7-code-highspeed` (256K, coding, thinking
cannot be turned off; the highspeed variant streams at ~180 tokens/s for
twice the price). There is no small or "flash" K3. On price, K3 is a mid-tier
closed model, not a bargain: Claude Sonnet 4.6's rate, and Claude Sonnet 5.5
($2 / $10) undercuts it per token while leading it on the coding boards;
thinking is always on and billed as output, which is why the adapter pins
effort below Moonshot's `max`. Choose K3 for the strongest open weights
(self-hostable) and the flat-rate 1M context; choose `kimi-k2.6` for cost;
or serve K3 through `MODEL_GATEWAY` (OpenRouter's endpoints run from about
$0.88 to $3.45 per 1M input, the cheap ones quantized). What works: tool calling
and delegation, strict `json_schema` structured output (K3 and K2.7 Code
document it; K2.6 is unstable on `$ref`/`oneOf`), SSE streaming, images as
base64 (Moonshot takes no public image URLs), MCP tools (they are function
tools to the model), `reasoning_content` surfaced as THINKING. Reasoning:
K3 takes a top-level `reasoning_effort` (`low` | `high` | `max`); the adapter
pins `DEFAULT_KIMI_REASONING_EFFORT` (`high`, `lib/config.ts`) unless the
agent's `reasoning:` says otherwise (`medium` is sent as `high`, which K3
has in its place), and maps `none` to `low` because K3 cannot stop
thinking. K2.x models take a `thinking: { type }` switch instead:
`reasoning: none` sends `disabled`, and any effort value is dropped from
the body. What does
not: native `web_search` (dropped with a warning; `web_extract` works, and
Moonshot's standalone `POST /v1/tools/search`, billed per call, could back
a client-side tool), and thinking carried across turns: `reasoning_content`
goes back to `kimi-k3`, `kimi-k2.6` and `kimi-k2.7-code` within the turn's
tool loop, never from an earlier turn. K3's open
weights mean the same id is served by OpenRouter, Together, Fireworks and
Vercel AI Gateway; with no direct key, `MODEL_GATEWAY` maps it to
`moonshotai/kimi-k3`. The row in the capability matrix is asserted against
the request body the adapter sends; one plain turn was verified live on
2026-10-03 (`npm run demo:models`, kimi-k3 at low effort, 17.9 s), tool
loops and search were not.

**DeepSeek.** `deepseek-*` ids route to `DeepSeekAdapter`
(`lib/models/deepseekAdapter.ts`, on the chat-completions base), against
`https://api.deepseek.com` (`DEEPSEEK_BASE_URL` for a proxy). Get a key at
platform.deepseek.com/api_keys. The family (USD per 1M tokens, off-peak,
checked 2026-10-22; peak, 01:00–04:00 and 06:00–10:00 UTC on weekdays, is
exactly double): `deepseek-flash` (DeepSeek-V4.1-Flash, the default), 1M
context, 384K output, vision, $0.15 in / $0.003 cache hit / $0.60 out;
`deepseek-v4-pro` (DeepSeek-V4-Pro), the same window, text only, $0.66 /
$0.022 / $1.98. The retired `deepseek-v4-flash` and
`deepseek-v4-flash-vision-exp` are still accepted (served by V4.1-Flash, at
Flash's price); `deepseek-chat` and `deepseek-reasoner` were retired after
2026-07-24, and a 404 names the current ids. The price rows (migration
0019) hold the peak rates, so a budget never underestimates a call. What
works: tool calling and delegation, SSE streaming, images as base64 on
`deepseek-flash`, MCP tools, `reasoning_content` surfaced as THINKING, and
thinking across a tool loop: DeepSeek returns 400 on a request with tools
unless every earlier assistant message carries its `reasoning_content`, so
the adapter sends it on all of them, earlier turns included (the same
model's stored state, an empty string where none is stored). Reasoning:
both models think by default at effort `high`, and nothing is pinned;
`reasoning: none` sends `thinking: { type: "disabled" }`, any other level
`thinking: enabled` with `reasoning_effort` `low` | `high` | `max`
(`medium` as `high`, `xhigh` rounded up to `max`). Temperature and the
penalties are ignored while it thinks. What does not: a strict schema
(DeepSeek has JSON mode, so an `output.schema` goes as `json_object` with
the schema asked for in the system message, and the engine validates the
reply; beside tools it is `set_model_response`), forced `tool_choice`
(weakened to auto: unverified in thinking mode), and native `web_search`
(DeepSeek's Search and Fetch are separate REST APIs; dropped with a
warning, `web_extract` works). Through `MODEL_GATEWAY` the ids go as
`deepseek/<id>`, and the gateway carries no reasoning state. The row in the
capability matrix is asserted against the request body the adapter sends;
it has not been run live.

**TypeSafe (Jev).** `jev-*` ids route to `JevAdapter`
(`lib/models/jevAdapter.ts`), against `https://api.typesafe.ai/v1/systemone`
(`TYPESAFE_BASE_URL` for a proxy). Get a key at console.typesafe.ai/keys.
Jev is a System One model, not a chat model: one request carries a `state`
and typed `questions`, and the answer is one typed decision per question
with calibrated probabilities, never prose, never a tool call, in about a
tenth of a second at $0.042 per million input tokens and nothing for output
(migration 0022). The engine makes it the model of a classifier agent: the
agent's `output.schema` becomes the questions (`lib/models/jev.ts`
`questionsFromSchema`: a boolean property is a yes/no `noul` question, a
string with `enum` or a `oneOf` of described constants is a `choice`, an
integer whose `oneOf` describes the levels 0..n-1 in order is a `score`;
the property's `description` is the question), the instruction and the
conversation's text are the state, and the final is the schema's object
with the raw answers under a reserved `jev` key, so code acts on
confidence. The ids are `jev-latest` (the default, TypeSafe's alias for the
newest stable release), `jev-preview`, `jev-1.14.0` and `jev-1.13.0`
(`GET /v1/models` lists them); 64k tokens per request, 32k per question.
What works: structured output, direct or through either gateway (Vercel AI
Gateway's `/typesafe/v1/systemone` as `typesafe-ai/jev`, OpenRouter's
`/api/v1/systemone` as `typesafe/jev-1.14`, `MODEL_GATEWAY_MODEL_MAP` for
either). What does not, by the nature of the model: tools and delegation
(dropped; the doctor names an agent with tools on a Jev id as a gap),
`reasoning:`, streaming (the final is the only response), images (dropped)
and native search. An agent with no `output.schema`, or with a property Jev
cannot decide (a free string, an array, a nested object), fails before any
call with `TYPESAFE_SCHEMA_REQUIRED` or `TYPESAFE_SCHEMA_UNSUPPORTED`,
naming the property and the shapes Jev takes. `examples/classifier.yaml`
is the pattern, and `decide()` from `melchizedek-agents/model` is the same
call from code, typed on its questions (`noul`, `choice`, `score`). The
row in the capability matrix is asserted against the request body the
adapter sends; the classifier and all four ids were run live through
Vercel AI Gateway on 2026-10-23 (answers in 150 to 715 ms); TypeSafe's own
API and OpenRouter's route were not.

**Decision files.** A decision model needs no agent. A decision file, in
`decisions/` under the agents folder, holds a `decision_name`, a `model`
(`jev-*` or `gemini-decision-*`), a `context` and typed `questions`:
`yes_no`, `choice` (2 to 255 `options`) or `score` (2 to 10 `levels`), each
with an `ask` and an optional `min_confidence`, below which its answer comes
back marked `unsure`.

```ts
import { loadDecision, runDecision } from 'melchizedek-agents/decisions';

const triage = loadDecision('decisions/support_triage.yaml');
const { answers, unsure } = await runDecision(triage, message);
answers.department.value;       // 'technical'
answers.department.confidence;  // 0.98
```

`gemini-decision-2` posts to Google's Decisions API with
`GOOGLE_GENAI_API_KEY`, or to a gateway's System One route; it is not served
on Vertex AI here, and on an agent it is refused at load. A failure is a
`DecisionError` with a `DECISION_*` code. `validateDecisionConfig` checks a
parsed file, `isDecisionFile` tells one from a syndicate, and
`decisionProvider` names a model's provider. Each call is a row in the
ledger with its tokens and cost, never the input or the answers (a failed
call records the provider's message, which may quote the input). A workflow
runs one as a `decision:` node and a script with `decide()` (§6). ADR 0174.

**Which path wins.** By default a provider's own key wins for its
provider and the gateway serves only what has no key (ADR 0012).
`MODEL_GATEWAY_PREFER=gateway` turns that round: every cloud id goes
through the configured gateway even beside a direct key, one bill and one
dashboard, at the gateway's fidelity (its own search, not the provider's). `MODEL_GATEWAY_EXCEPT`
is a comma list of provider ids that take the opposite of the preference
either way: `gemini` under `prefer=gateway` keeps Gemini on its own key for
grounding; `xai` under the default sends Grok through the gateway while
everything else stays direct. Two things never move: `ollama/*` is always
direct, and an A2A caller's own key (BYOK) funds its provider directly. A
preference whose path is not funded falls back to the other; an unknown
preference word or a provider name the list does not know is named by the
doctor (ADR 0145). Both variables are read through the credential source,
like the key.

**What a gateway gives back** (ADR 0146). An agent's `web_search` (or
`google_search`) is not dropped on the gateway path: it runs as the
gateway's own search, on any model. Vercel AI Gateway runs a server tool
(`vercel:exa_search` by default; `MODEL_GATEWAY_SEARCH` picks `exa`,
`perplexity`, `parallel`, `browserbase` or `tako`): the gateway searches,
folds the results into the model's context and answers in the same
response, the span counts the calls, and no citations come back. OpenRouter
runs its web plugin, which is the provider's native search where the model
has one (OpenAI, Anthropic, Google, xAI) and Exa elsewhere
(`MODEL_GATEWAY_SEARCH` picks `native`, `exa`, `firecrawl`, `parallel` or
`perplexity`), and returns `url_citation` annotations the adapter keeps as
the final's `grounding.citations`. `MODEL_GATEWAY_SEARCH=off` drops the tool
as before. `MODEL_GATEWAY_SEARCH_RESULTS` (default 3) is passed as each
engine's count, Exa on its instant type and Perplexity under a cap of
2,000 tokens a result (ADR 0148), because the gateway folds the results into
the prompt as input tokens: measured live, Exa at three results carried
7,000 to 17,600 prompt tokens for a one-line question (unbounded, 13,000 to
20,000), Perplexity at three 6,200. Each gateway also bills its search on
top of the tokens (Exa about $0.007 a request on OpenRouter; Vercel prices
its engines). A gateway is for billing and breadth, not for grounding: for a
search-heavy agent, keep the provider that does the searching on its own key
(its native search and citations) and let the gateway serve the rest, which
a direct key beside the gateway key does by default and
`MODEL_GATEWAY_EXCEPT` keeps under `MODEL_GATEWAY_PREFER=gateway`. xAI's `x_search`
and `collections_search` have no gateway form and are dropped. Long-term
memory's embedder follows the same rule: with no key for the embedding
provider, or under `MODEL_GATEWAY_PREFER=gateway`, it embeds through the
gateway's `/embeddings` when the gateway carries the same model (Vercel
carries `google/gemini-embedding-001` and `openai/text-embedding-3-small`
and honours `dimensions`, checked live at 768; OpenRouter carries OpenAI's
only), so a store embedded directly and one embedded through the gateway
hold the same vectors; a gateway that lacks the model changes nothing.
OpenRouter carries no Gemini embedding model, so with no Gemini key the
documented answer there is `MEMORY_EMBEDDING_PROVIDER=openai`
(`text-embedding-3-small` at 768, a tenth of Gemini's price), with one
caveat the store now enforces (migration 0023, ADR 0147): a memory store
records the provider, model and dimension its vectors come from on its
first write and refuses a different model at start, since two models'
vectors do not compare even at the same size; switching means re-embedding
every stored fact, which `npm run memory -- reembed` does (a dry run first;
`--yes` writes): with `MEMORY_EMBEDDING_*` set to the new embedder it walks
the facts in id order, writes each page's vectors back and records the new
model last, under an advisory lock on `DATABASE_URL`, so an interrupted run
leaves the old record in place (ADR 0148). `npm run doctor` prints a
`memory` line saying what would embed here, or what to set.

**Which keys do I need?** `npm run doctor` (the `melchizedek-doctor` bin)
reads every syndicate YAML, resolves each agent's model under your `.env`,
and prints one table — agent, model, provider, which declared server-side
tools that path runs natively (✓) or drops (✗), and whether the path is
funded — with one verdict per syndicate and the variables that would
unlock the most. Read-only; no key value is ever printed, and a
`MODEL_GATEWAY` it does not recognise is named as such, never repeated.
`--check` exits 1 on a blocked syndicate, a runtime problem, an
unrecognised `MODEL_GATEWAY`, a problem with the server's OAuth or
credential settings, or a tool's OAuth grant whose hosts
`MELCHIZEDEK_OAUTH_HOSTS` refuses. Every
starter-pack file opens with a `# tier:` header (`keyless`, one provider
such as `gemini`, or `multi-provider`) the doctor checks against the
models. `GOOGLE_GENAI_API_KEY` alone runs every `gemini`-tier example
(`current_events.yaml` also needs `X_BEARER_TOKEN` for its X search).

**Start on the key you have: `npx melchizedek-init`.** It copies a
shipped template (`--template <name>`, `--list` for the names) into
`config/agents/` and runs it on a provider you can call. It loads `.env`
first, so a key in your project's `.env` counts. `--provider auto`, the
default, picks the first of gemini, anthropic, openai, xai, moonshot,
deepseek whose own key variable is set; `MODEL_GATEWAY_API_KEY` with no
provider key counts as gemini; with neither, the file is kept as shipped.
`--provider <name>` names it instead, and `--provider ollama` keeps the
file as shipped; Ollama and TypeSafe are never picked by `auto`. The copy
and each file it nests move by tier: each Gemini model, and a local
`ollama/…` model read as the light tier, becomes that provider's light,
standard or strong id, with the settings and Gemini-only tools the new
model cannot use taken out (`melchizedek-agents/modelTiers` and
`melchizedek-agents/modelBase` export the table and the rebasing). Models
of other providers stay. `--model <id>` sets every agent to one id instead;
`--provider` with `--model` exits 2. `init` prints which provider it chose
and the variable that decided it, never its value.

**Not sure where to start? `npx melchizedek-setup`** (`npm run setup` in a
clone) opens a menu of authentication levels: no key (Ollama), one
provider's key, several, a gateway key, Vertex AI / Bedrock / Azure,
per-caller keys (BYOK), caller identities (`A2A_AUTH`), OAuth tool grants,
Sign in with ChatGPT on your own machine (local only, ADR 0126), and an
honest entry for Codex CLI, Claude.ai and Gemini CLI sign-ins, which the
engine does not use. Each prints a startup guide: variable names
and shapes, the doctor check, the shipped files that run there, and the
first commands. `--auto` reads the doctor's result and prints the guide
for the highest level it detects, names only. The same guides, generated
from the same code, are [`ONBOARDING.md`](./ONBOARDING.md).

**One key instead of several — the gateway fallback.** Direct adapters
are canonical: the native features above exist only on a provider's own
endpoint. But with `MODEL_GATEWAY=vercel` (or `openrouter`) and
`MODEL_GATEWAY_API_KEY` set, any cloud model id whose direct key is
*absent* is served through that gateway's OpenAI-compatible endpoint
(`lib/models/gateway.ts` owns the rule). By default a present
provider key wins for its own ids (`MODEL_GATEWAY_PREFER` and
`MODEL_GATEWAY_EXCEPT` change that, above), Ollama never routes through a gateway, and adding a
direct key later restores that provider's native search with no YAML
change. Through the gateway `web_search` and `google_search` run as the
gateway's own search (above); `x_search` and `collections_search` are dropped — the doctor
and the startup log say so per agent, and the span records
`llm.transport = gateway:<id>` and `llm.capability.dropped` while
`llm.provider` keeps the upstream attribution. Tool calling, structured
output, `reasoning_effort` and streaming work unchanged. Optional dials:
`MODEL_GATEWAY_BASE_URL` (a self-hosted proxy speaking the same dialect),
`MODEL_GATEWAY_MODEL_MAP` (`from=to,…` wire-name overrides; the mapper
already turns `claude-sonnet-4-6` into `anthropic/claude-sonnet-4.6`). The
A2A `X-API-Key` never selects the gateway — the gateway key is server
environment only.

**Cloud platforms and proxies (ADR 0023).** The model id picks the provider;
`<PROVIDER>_PLATFORM` picks how it is reached. Keys in the environment against
the vendor's public API stay the default.

| Path | Set | Credential |
|---|---|---|
| Gemini on Vertex AI | `GEMINI_PLATFORM=vertex` (or genai's `GOOGLE_GENAI_USE_VERTEXAI=true`), `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION` | Google Application Default Credentials |
| Claude on Bedrock | `ANTHROPIC_PLATFORM=bedrock`, `AWS_REGION` | the AWS credential chain; needs `@anthropic-ai/bedrock-sdk` |
| Claude on Vertex AI | `ANTHROPIC_PLATFORM=vertex`, `ANTHROPIC_VERTEX_PROJECT_ID` (or `GOOGLE_CLOUD_PROJECT`), `CLOUD_ML_REGION` | Google ADC; needs `@anthropic-ai/vertex-sdk` |
| GPT on Azure OpenAI | `OPENAI_PLATFORM=azure`, `AZURE_OPENAI_ENDPOINT` | `AZURE_OPENAI_API_KEY`, else Entra ID through `@azure/identity` |
| A proxy in front of Anthropic or OpenAI | `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` | the provider's key |

`ANTHROPIC_MODEL_MAP`, `OPENAI_MODEL_MAP` and `GEMINI_MODEL_MAP` (JSON, YAML id
→ platform id) translate ids a platform names differently: a Bedrock inference
profile, a Vertex AI version suffix, an Azure deployment name. Unlisted ids pass
through. The A2A `credentials` plug point may return, per request, an API key
or a partial endpoint (`baseURL`, `apiKey`, a `token` source, `project`,
`location`, `region`, `models`) merged over the environment's. Memory
extraction and embeddings follow the Gemini platform, so a Vertex AI
deployment needs no AI Studio key.

Native web search is not sent on Bedrock, Claude-on-Vertex or Azure (Gemini
grounding is kept on Vertex AI); the capability report, the startup log and
the doctor say so per agent. `npm run doctor` prints one `endpoint` line per
configured platform with its credential source and anything missing. These
paths are tested against mocked SDK clients and have **not** been run against
the live clouds from this repository.

`lib/models/registry.ts` is the single routing seam: `resolveAdapter`
turns the YAML's model string into its provider's adapter, and
`logProviderStatuses()` reports which providers have a key
(Ollama needs none) and, given a log function, logs a line per provider;
it registers nothing. Missing keys produce clear skip messages, and only
the providers a syndicate actually declares are required.
Mixed graphs are supported — each agent picks its own provider, one
line each. `config/agents/examples/claude.yaml` is the minimal Claude example;
`config/agents/examples/model_zoo.yaml` declares one lightweight agent per
provider, and `npm run demo:models` proves the whole surface: one
prompt to every available provider, printing input, thinking (qwen3
`<think>` blocks, Claude extended thinking, GPT reasoning summaries,
Grok reasoning, Kimi and DeepSeek reasoning_content), output, and a per-request token/latency trace; add
`-- --search` to watch four native web searches plus the local
omission. Providers without keys are skipped, never fatal. Each agent
runs as a one-agent syndicate through `runSyndicateTurn`.

Reasoning/thinking: scratchpads from every provider are surfaced as
dimmed THINKING output and kept out of session history. On Claude, any
`reasoning:` other than `none` (or the deprecated
`generateContentConfig.thinkingConfig.thinkingBudget`) enables Anthropic
extended thinking, tools included: the signed thinking blocks ride on the
response's parts as `providerState` and are replayed verbatim within the
turn's tool loop (ADR 0046). GPT's reasoning ids (o-series, `gpt-5*`) and
`grok-4.5`, `grok-4.6` and `grok-4.7` do the same with their encrypted
reasoning items.
Their requests send `store: false`, so the vendor keeps no copy of the
response (ADR 0050).

The engine's own model contract is `lib/models/contract.ts` (ADR 0048),
importable as `melchizedek-agents/models/contract`. It defines the message
format, request, response stream and adapter interface of the native
runtime (ADR 0045), with no `@google/*` in its import graph, and every
provider's adapter implements it. `wiki/models/model-contract.md` gives
each field's purpose and its mapping onto every provider's wire. The
native loop calls the adapters directly, charging each call against
`max_steps`, passing the turn's abort signal and opening the
`llm.request` span (ADR 0053).
Gemini's adapter is `GeminiAdapter`
(`melchizedek-agents/models/geminiAdapter`, on `@google/genai`)
([ADR 0100](./wiki/decisions/0100-gemini-row-asserted-on-the-engine-adapter.md)).
`resolveAdapter(modelId, { apiKey, keyProvider, endpoint, gemini })` in
`melchizedek-agents/models/registry` returns any id's contract adapter
from the prefix table, with the gateway rule, BYOK scoping and endpoints;
`resolveModel` returns the same `ModelAdapter` for a BYOK path (ADR 0060).
Every Gemini id gets `GeminiAdapter`: `GEMINI_ADAPTER=engine` (or
`gemini: 'engine'`) changes nothing, and `adk` throws, naming 1.0.0.
`resolveAdapterWithFallback` wraps an agent's model and `fallback_model`
in a `FallbackAdapter`.

`melchizedek-agents/model` is the model layer on its own (ADR 0068): the
contract's types,
`ClaudeAdapter`, `GptAdapter`, `GrokAdapter`, `KimiAdapter`, `DeepSeekAdapter`,
`JevAdapter` (with `decide`, `noul`, `choice`, `score`, `questionsFromSchema`
and `objectFromAnswers` beside it), `OllamaAdapter`, `GatewayAdapter`,
`GeminiAdapter`, the
`ChatCompletionsAdapter` base, `resolveAdapter`,
`resolveAdapterWithFallback`, `FallbackAdapter` and the circuit breaker's
helpers. A project that only calls models imports from there. Its
`resolveAdapter` gives a Gemini id `GeminiAdapter`; `resolveModel` is not
in it.

An application that keeps keys outside the environment (an OS keychain,
a secret manager) sets one credential source, asked by the same variable
names at each use, before `process.env` (ADR 0133):

```ts
import { setCredentialSource } from 'melchizedek-agents';
setCredentialSource((name) => keychain.get(name)); // e.g. 'ANTHROPIC_API_KEY'
```

Every key read goes through it: the adapters, the gateway, provider
status, embeddings and the image tools. A key removed from the source
stops being sent on the next request.

Every model request also emits an `llm.request` OpenTelemetry span
(provider, model, input/output/thinking tokens, latency). Scripts print it
as an `[OTEL_SPAN_JSON]` line; `melchizedek-chat` and the `syndicate:*`
scripts keep those lines off unless `OTEL_CONSOLE_SPANS=true`. Set
`TELEMETRY_SUPABASE=true` to persist
spans to the `adk_telemetry` table (run `db/telemetry.sql`, then
re-run `db/hardening.sql` — schema below). On `DATABASE_URL`, set
`TELEMETRY_POSTGRES=true` instead to write the same rows through the
storage's own pool; an application that builds its own storage passes
`postgresStorage({ ledger: true })` (ADR 0131). Use one sink:

`db/telemetry.sql` (idempotent) creates three tables: `adk_turns` — one
row per turn with input, output, the responding agent, the plan-dispatch
route, errors, tokens, model-vs-tool latency, the tool calls with their
responses, the ids that join it to `adk_sessions` (`session_id`,
`invocation_id`), provenance (`config_hash`, `engine_version`) and a
full-text `search` column; `adk_telemetry` — one row per span of the
turn's tree (the root, `agent.invoke`, `model.call`, `llm.request`,
`tool.execute`, script and workflow spans), each with `parent_span_id`
(the nearest ancestor that has a row), `kind` (`turn | agent | model |
tool | script | node | step`) and `error` (migration 0016, ADR 0139); a tool
span carries `tool.args` and `tool.result` (redacted, then cut at 8 KB),
and tokens sit on the `llm.request` rows and the root, never on a
`model.call` row; and `adk_payloads` — full prompts and responses per model call,
kept by policy (`TELEMETRY_PAYLOADS=off|errors|sample|all`,
`TELEMETRY_PAYLOAD_SAMPLE`, `TELEMETRY_PAYLOAD_TTL_DAYS`) and expired by
`melchizedek_prune_telemetry()`. A row from a failed call's `llm.request`
span holds the request in the model contract's shape (`model`, `system`,
`messages`, `tools`, …), whichever adapter made the call. The native loop
opens `agent.invoke <name>`, `model.call` and `tool.execute <name>` spans;
a clean call's row comes from `model.call` and holds the request and the
adapter's response in the contract's shapes. Rows written before 1.0.0
under ADK's `invoke_agent`, `call_llm` and `execute_tool` spans hold ADK's
request, and the ledger still reads them (ADR 0076). The view `adk_turns_production` excludes
eval and classifier turns. `adk_turns.cost_usd` and `adk_telemetry.cost_usd`
are filled at write time by a trigger from `model_pricing` (migration 0015,
USD per million tokens, seeded by the migrations with a
`verified_at` per row; NULL means unchecked): a model call from its model and
tokens, a turn from its per-model usage (`syndicate.usage` on the root span,
input summed per call), thinking at the output rate unless the row sets
`thinking_per_mtok`. A model with no row leaves the call and its turn NULL,
never a partial sum; `ollama/*` costs zero. Add or change a rate with an
`INSERT … ON CONFLICT (model) DO UPDATE` on `model_pricing`; rows already
written keep the rate in force when they were written (ADR 0136).
Prompt-cache tokens are parts of the input: each `llm.request` records
`llm.tokens.cache_read` / `llm.tokens.cache_write` (and
`llm.finish_reason`), `adk_telemetry` and `adk_turns` carry
`cache_read_tokens` / `cache_write_tokens` (the turn's summed over its
calls), and `syndicate.usage` carries `cache_read` / `cache_write` per
model. `model_pricing.cache_read_per_mtok` / `cache_write_per_mtok` price
them (migration 0017; NULL prices them as input), seeded for Anthropic and
OpenAI from their price lists (ADR 0139). Migration 0019 adds DeepSeek (at
its peak rate) and Moonshot Kimi rows; 0022 adds TypeSafe Jev and
0029 `gemini-decision-2` (input only, output free).
**A program's run.** A program that runs several turns records itself
with `traceRun({ name, id?, meta? }, fn)` and `traceStep(name, fn, { meta? })`
(from the package index, or `melchizedek-agents/observability/run`; ADR
0159). A step is a span named `step.execute <name>` with a row of kind
`step`; a run is a step with no parent, in a trace of its own. Every turn
started inside one stays the root of its own trace (a turn never joins a
span the calling code has active) and carries `run.id`, `run.name` and
`run.step_span_id`, which the ledger keeps in `adk_turns.run_id` and
`run_step_span_id`; steps, and model calls made directly under them,
carry `adk_telemetry.run_id` (migration 0026, with partial indexes on
`(run_id, ts)`). A step records its name, timing, failure and `meta.*`
labels (the metadata limits above), never an argument, a result or an
error message. **A model call outside an agent** is traced with
`traceModelCall({ provider, model }, fn)`, where `fn` returns
`{ result, usage? }` (`usage` as `{ inputTokens, outputTokens,
thinkingTokens?, cacheReadTokens?, cacheWriteTokens? }`): it gets the
`llm.request` row an agent's call gets, under its step, priced when
`model` is an id `model_pricing` holds, and the run's root step counts it
(`run.llm_calls`, `run.models`). Apply migration 0026 before an engine
that writes these columns starts against a ledger.
Operate it with `npm run telemetry:stats`,
`telemetry:prune` and `telemetry:replay` (the exporter spools failed
batches to `outputs/telemetry-deadletter.ndjson`).

**Open-weight local models**: `ollama/*` ids (e.g. `ollama/qwen3:8b`)
route through `lib/models/ollamaAdapter.ts` to a local Ollama daemon over
its OpenAI-compatible API (`OLLAMA_BASE_URL`, default
`http://localhost:11434/v1`). No key is required, and a syndicate whose
*every* agent is `ollama/*` runs with no `.env` at all —
`config/agents/examples/tutor.yaml` (single agent), `council.yaml` (council)
and `assistant.yaml` (conversation, summaries, a task list, background jobs)
are the worked examples. The adapter translates the contract's messages to
OpenAI-style messages, including tool calls (so delegation works),
image parts as data URIs (so `ollama/qwen3-vl:8b` can see), and JSON
response mode; reasoning models' `<think>…</think>` scratchpads are
stripped from replies. Choose models by capability: qwen3:8b is the
smallest pulled model with reliable tool calling; qwen3-vl:8b adds
vision.

Model floor: agent transfer (subagent delegation) requires
a Gemini 3 or later model (`gemini-4-hydrogen` is the default) — older flash models reject it with
`[400] Tool call context circulation is not enabled`. For `ollama/*`
agents the equivalent floor is tool-calling support in the model
itself; delegation runs through ordinary function calls to the subagent tools.

## 6. A2A service mode

`npm run start:a2a -- <file>.yaml` (package: `npx melchizedek-serve
<file>.yaml`) serves a syndicate as an A2A 1.0 agent that also accepts A2A
0.3 clients (most platforms still speak 0.3; a request without an
`A2A-Version` header is treated as 0.3, per the spec): an agent card listing
both versions' endpoints, JSON-RPC and REST transports, and the task
lifecycle. In your own Express
app, mount `(await createA2AApp(options)).app` instead — same server, same
options. `demo/a2a_demo.mjs` is a complete client. `examples/capstone/` (in the
repository, not the package) is a complete application in front of the
server: a page, a backend that takes the user from its own session and
sends `X-User-Id`, an MCP tool, failure states and an evaluation pack; its
README has the commands.

#### Routes

| Route | Auth | Purpose |
|---|---|---|
| `GET /healthz` | none | liveness — always 200 while the process runs |
| `GET /readyz` | none | readiness — 503 while draining for shutdown |
| `GET /metrics` | `A2A_METRICS_TOKEN` | Prometheus text: tasks by agent, outcome and caller; model calls; tokens by kind; task duration; tasks in flight. Absent unless the token is set |
| `GET /.well-known/agent-card.json` | bearer | the default syndicate's card |
| `POST /a2a/jsonrpc`, `/a2a/rest` | bearer | the default syndicate |
| `GET /<agentId>/.well-known/agent-card.json` | bearer | another syndicate's card; its URLs point at `/<agentId>/a2a/...` |
| `POST /<agentId>/a2a/jsonrpc`, `/<agentId>/a2a/rest` | bearer | another syndicate (`A2A_SERVED_AGENTS` restricts which) |
| `DELETE /memory` | bearer | erase everything stored for the calling scope: facts, sessions (with subagent rows), ledger rows, A2A tasks and the third-party tokens held for its tools, including conversations whose sessions have expired, with per-store counts; `?all=1` covers every memory namespace |
| `POST /feedback`, `/<agentId>/feedback` | bearer | an end user's rating of a turn (ADR 0140): `{ "taskId" or "traceId", "score": "up" \| "down" \| 1–5, "comment"?, "userId"? }` → `201 { ok, traceId }`; one `adk_labels` row (below). 501 without the ledger |

"bearer" means the credential `A2A_AUTH` asks for (below); with no
`A2A_SERVER_SECRET` and no authenticator the server binds `127.0.0.1` only.
In BYOK mode every task route also needs `X-API-Key`. The card declares
what is required in `securitySchemes`.

#### Who the caller is, and whose data it is

`A2A_AUTH` picks a built-in authenticator (`lib/a2a/identity.ts`, export
`melchizedek-agents/a2a/identity`), and the authenticator decides the
scope key every session and memory is stored under:

- **`secret`** (default): every caller presents `A2A_SERVER_SECRET`, and
  the calling backend names its end user in `X-User-Id`.
- **`callers`**: one bearer token per calling backend. `A2A_CALLERS` lists
  `name:sha256[:scope]` entries separated by `;`, so the configuration holds
  only token hashes. A caller owns its scope (its name, unless one is given),
  and an `X-User-Id` it sends nests beneath it. The scope does not depend on
  any model key. Mint a caller with
  `npx melchizedek-serve --new-caller <name> [--scope <scope>] [--token-file <path>]`.
  While `A2A_SERVER_SECRET` is still set it keeps working beside the tokens,
  with its old scoping, so callers move over one at a time.
- **`jwt`**: a JWT from your identity provider: `A2A_JWT_JWKS_URL` (or an
  HS256 `A2A_JWT_SECRET`), with `A2A_JWT_ISSUER` and `A2A_JWT_AUDIENCE`
  required and `exp` checked. The scope is the `sub` claim
  (`A2A_JWT_SCOPE_CLAIM`), under `A2A_JWT_TENANT_CLAIM` when set.
  `X-User-Id` is ignored: the token is the user.
- **`header`**: a gateway in front authenticates users and names them in
  `A2A_TRUSTED_USER_HEADER`. Requires `A2A_SERVER_SECRET`, which only the
  gateway may hold, so no other client can set the header.

In code, spread an authenticator into the factory:
`createA2AApp({ ...callerTokens(parseCallers(spec)), keyMode: 'byok', … })`,
or pass your own `resolveRequest`.

#### Budgets, the task record, and the ledger

- **Budgets** (`A2A_BUDGETS`, option `policy: budgets(config)`): daily limits
  per UTC day on tasks, model calls and tokens, per caller (`perCaller`, with
  overrides by name in `callers`) and per scope (`perScope`, one end user).
  Example: `{"perCaller":{"tokens":5000000},"callers":{"reports":{"tasks":100}},"perScope":{"tasks":50}}`.
  A task over budget ends `rejected` with the reason, before it takes a slot.
  The counts live in the `melchizedek_usage` table (`db/migrations/0004_usage.sql`)
  when Postgres or Supabase is configured, else in process memory. A store
  that cannot be read refuses the task.
  `budgets(config, { onBudgetState, warnAt, hardStop })` adds two hooks.
  `onBudgetState(state)` is called with each subject's standing after every
  task (`cause: 'record'`) and when a task arrives over a limit
  (`cause: 'admit'`, `stopped` saying whether it was refused):
  `{ subject: 'caller:<name>' | 'scope:<hash>', day, usage, limits?,
  level: 'ok' | 'warn' | 'over', reached?, agentId }`, `warn` from `warnAt`
  (default 0.8) of any limit, so a consumer can mirror a deployment's
  spend. `hardStop: false` makes the limits advisory (reported, not
  enforced); a function `(subject) => reason | undefined` is an outside
  stop asked at admission after the limits, whose reason refuses the task
  (a desktop app serving locally passes its monthly spend check, with
  `budgets({}, { hardStop })`). It may throw; that refuses too.
- **End-user feedback** (`POST /feedback`, `lib/a2a/feedback.ts`, ADR 0140):
  a product's thumbs or 1–5 rating of a turn, named by its A2A `taskId` (a
  dispatch task's answer, not its classifier turn) or its `traceId`, with an
  optional `comment` (at most 4,000 characters) and the product's own
  `userId` ([A-Za-z0-9._@:+/-], at most 128; a credential-shaped one is
  refused). It writes one `adk_labels` row: `ref` and `trace_id` the turn's
  trace id, `labeler = 'end-user'`, `fields = { score, userId }` (`score`
  the string or the number as sent, `userId` null when none), `note` the
  comment through the telemetry redactor (`TELEMETRY_REDACT`), null when
  none. The route is behind the bearer, the authenticator and the task rate
  limit like a task, with its own 32 KB body limit. A caller rates only
  turns whose `user_id` is its scope (or beneath a scope that owns nested
  ones) unless it holds an operator credential; another's turn answers the
  same 404 as a missing one, and a turn reaches the ledger a few seconds
  after it ends. One label per turn per `userId` (else per scope) per
  minute, per process: 429 with `Retry-After`. Answers never repeat what
  was sent. It needs the ledger in Postgres: `postgresStorage({ ledger:
  true })` supplies `storage.feedback`, and `postgresFeedbackStore(pool)`
  builds one on any pool with `db/telemetry.sql` applied; the supabase-js
  path has none.
- **One record per task** (option `onTaskEnd`): task id, trace id, agent,
  caller, a hash of the scope, status, reason, duration, model calls and
  tokens. The trace id is the one the turn's spans and its ledger row carry,
  and the audit trail's `task.end` row names both ids, so one id joins the
  log, the ledger, the audit trail and your tracing backend. A request
  carrying a W3C `traceparent` header is linked, not joined: the turn's root
  span links to the caller's span and records `caller.trace_id`, and the
  record carries `callerTraceId`. The turn keeps a trace id of its own, since
  ledger attribution and erasure key on it and a caller must not choose it.
  `A2A_LOG_FORMAT=json` prints every server line as JSON, this record included.
- **Every state a task enters** (option `onTaskState`): `{ taskId, contextId,
  state, syndicate, agentId, traceId?, at }` after each new state the server
  publishes: `submitted`, `working` (with the first progress line), then
  `completed`, `failed`, `canceled`, `rejected` or `input-required`. A repeat
  of the state is not reported again; `traceId` is there once the turn's root
  span started; `at` is ms since the epoch; a throwing hook is ignored. For a
  live view of work in flight. A caller polling instead reads the same state
  with `tasks/get` (below).
- **The audit trail** (`melchizedek_audit`, `db/migrations/0012_audit_log.sql`;
  option `audit`, supplied by `postgresStorage`): one row per failed
  authentication (`auth.failure`), task outcome (`task.end`), erasure
  (`memory.erase`) and tool credential stored, refreshed, revoked or erased
  (`credential.put`, `.refresh`, `.revoke`, `.erase`, naming the provider and
  app, never a token), with the caller's name, the source address, the agent and
  task ids, and a hash of the scope. Never a scope key and never conversation
  content. A trigger refuses UPDATE and DELETE; rows leave only through
  `SELECT melchizedek_prune_audit(<days>)`, which you schedule (pg_cron, or a
  job) for the retention your evidence needs, since the source address is
  personal data. A failed write is logged once and each event is printed to
  stderr as JSON until writes recover. A database owner can still alter the
  table; ship the rows to a store you do not administer when the evidence must
  survive that.
- **Rate limit**: with an authenticator it counts per caller (an operator's
  backend) or per scope (an end user); under the shared secret, per IP.
- **The telemetry ledger is redacted before it is written**:
  `TELEMETRY_REDACT=secret` (default) removes key-shaped credentials; add
  `email`, `phone`, `card` (Luhn-checked) or `ssn`, or plug in your own with
  `setTelemetryRedactor(fn)`. Sessions and memory are not redacted; use
  `DELETE /memory` there.

#### Where your data goes

What a deployment sends where, how long it is kept, and the setting that
changes it. "Your Postgres" is the database `DATABASE_URL` (or Supabase)
names; nothing is kept by the framework anywhere else.

| Data | Goes to | Kept | Change it with |
|---|---|---|---|
| The prompt: the user's message, the conversation, tool results | The model provider of each agent that runs (the model-id prefix) | The provider's policy | The `model:` lines in the YAML; `ollama/` ids stay on your machine |
| Tool calls (`web_search`, `web_extract`, OpenAPI, MCP) | The tool's own host | That host's policy | The agent's `tools:`, `openapi:`, `mcp_server_url` / `mcp_tools` |
| Sessions (conversation history) | Your Postgres, `adk_sessions` | 7 days after the last message | `ttlDays` (`postgresStorage`) |
| Long-term memory facts | Your Postgres, `adk_memory_facts`; **the transcript is also sent to the extraction and embedding providers, Gemini by default whatever the agents run on** (the server warns at boot when they differ; through the gateway when it carries the embedding model, ADR 0146) | Until erased, or `memory_retention_days` | `MEMORY_EXTRACTION_MODEL`, `MEMORY_EMBEDDING_PROVIDER`, `memory_retention_days` |
| The ledger: each turn's input, output and tool results (key-shaped secrets redacted) | Your Postgres, `adk_turns`, `adk_telemetry` | **Until you prune it**: schedule `melchizedek_prune_telemetry(<days>)` | `TELEMETRY_REDACT`, the prune's `turn_days` |
| Sampled full model requests | Your Postgres, `adk_payloads` | 30 days | `TELEMETRY_PAYLOADS`, `TELEMETRY_PAYLOAD_TTL_DAYS` |
| Traces, when `OTEL_EXPORTER_OTLP_ENDPOINT` is set | Your OTLP collector, conversation content included with key-shaped secrets redacted (`off` drops it) | Your collector's policy | `OTEL_EXPORT_CONTENT` (`redacted`, `off`, `raw`) |
| Third-party OAuth tokens held for tools, per end user (when `postgresStorage({ credentials })` is used) | Your Postgres, `melchizedek_tool_credentials`, sealed with AES-256-GCM under `MELCHIZEDEK_CREDENTIAL_KEY`, which never reaches the database (migration 0013) | Until revoked or erased | The provider config; the key |
| The audit trail (no content) | Your Postgres, `melchizedek_audit` | Until `melchizedek_prune_audit(<days>)` | The prune schedule |
| The task record (no content) | stdout | Your log platform's policy | `A2A_LOG_FORMAT` |

`DELETE /memory` erases a user from every Postgres store above except the
audit trail, which holds no content, only a hash of the scope. It does not
reach a provider's own retention: read each provider's data terms, and the
business associate or data processing agreement you need with it, before
sending it regulated data.

#### Who pays

`A2A_KEY_MODE` (option `keyMode`), whatever the authenticator:

- **`server`** (default): the server's own provider keys pay for every
  model call (or your `credentials` plug point supplies a key per request).
- **`byok`**: the caller's `X-API-Key` funds agents on the provider named
  by `X-Provider`; agents on other providers, tools and memory extraction
  still run on the server's keys. Under `A2A_AUTH=secret` only, the key's
  hash also scopes the data (`a2a-<hash>`, with `X-User-Id` beneath it).
  That was the only behaviour before 0.16. A deployment holding data from
  then keeps reaching it with `byok`, or by moving to `A2A_AUTH=callers`
  with each caller's scope set to its existing `a2a-<hash>` silo.

#### Headers

| Header | Meaning |
|---|---|
| `Authorization: Bearer <token>` | the server secret, this caller's token, or a JWT, per `A2A_AUTH` |
| `X-User-Id` | the end user this request is for (`[A-Za-z0-9._-]{1,64}`); sessions and memory are stored under it (under a caller token, beneath the caller's scope; ignored with a JWT). Authenticate your users before sending it. |
| `X-API-Key` | BYOK mode only: the caller's model key (see above) |
| `X-Provider` | BYOK mode only: which provider `X-API-Key` belongs to (default `google`) |
| `X-Surface`, `X-Surface-Guild`, `-Channel`, `-User` | optional, telemetry only |
| `X-Melch-Meta-<key>` | optional, telemetry only: `meta.<key>` (the key lowercased) on the turn's root span, with the limits of the YAML's `metadata:`. A header outside them is refused with 400. The A2A message's own `metadata` object adds its scalar entries the same way (a header wins a key both name; other entries are skipped). At most 32 keys a turn, the YAML's first; a key the YAML declares, or one starting `agent.`, is never taken from a request; a credential-shaped value is dropped ([ADR 0141](./wiki/decisions/0141-metadata-and-the-task-state-hook.md)). |

#### Sessions

`message.contextId` names the conversation — it goes **inside** `message`.
Calls with the same value continue one session; a `contextId` beside
`message` is ignored and every call starts fresh. Sessions are durable with
Supabase and expire seven days after the last turn (a nightly prune from
`db/migrations/0001_base.sql` deletes them). A syndicate declaring `memory_system: internal-only` keeps its
transcripts in process memory even when Supabase is configured.

#### Tasks, streaming, cancel

(Method names below are 0.3's; 1.0 clients use `SendMessage`,
`GetTask`, `SendStreamingMessage`, `CancelTask` and the 1.0 enum spellings.)
`message/send` blocks until the turn finishes unless the request sets
`configuration.blocking: false`; then poll `tasks/get` with the returned
task id (`{"jsonrpc":"2.0","id":2,"method":"tasks/get","params":{"id":"<task id>"}}`):
`result.status.state` is `submitted`, `working`, `input-required` (an
approval, a question or a consent waits; the status message says which),
`completed`, `failed`, `canceled` or `rejected`, and once it is final,
`result.status.message` carries the answer or the reason. `message/stream`
emits `[STATUS]` progress updates (tool calls, the chosen route, guard
notes) and the answer as the final status message. With
`A2A_STREAM_TEXT=true` (`streamText` in code) it also streams the answer as
the model writes it, as chunks of an artifact named `answer`: the first
chunk opens it, later chunks append, text the agent wrote before calling a
tool is withdrawn (an empty replacement), and the artifact is closed
(`lastChunk`) with the text the user actually receives, which the final
status message repeats. A syndicate with `guards:` never streams, because a
guard reads the whole answer before any of it leaves; the dispatch
classifier never streams either. One conversation runs one turn at a time:
a second message on a busy `contextId` waits for the first turn (up to
`A2A_TURN_LOCK_WAIT_MS`, default 30 s) and is then `rejected` with "still
running". The lock is in-process by default and a Postgres advisory lock
with `DATABASE_URL`, so it holds across instances. `tasks/cancel` stops a running task, including the model call
in flight, and the task ends `canceled`. Final states: `completed`,
`failed` (the message names the stage and the provider's reason),
`canceled`, `rejected` (a file its model does not read, a file by URL, an empty message, or the server at
capacity). Message parts may be `text` or `data` (sent to the model as
JSON), or an inline file the agent's model reads, up to
`A2A_MAX_FILE_BYTES` a message on `melchizedek-serve` (default 10 MiB; `0`
refuses files). `createA2AApp` refuses files unless `maxFileBytes` is set.

In code, `runSyndicateTurn`'s `events` follow a turn as it runs:
`onProgress` (the `[STATUS]` lines), `onEvent` (every event of the
answering agent), `onTextDelta`/`onTextReset` (its reply as it is written,
with `streaming: true`), and `onAgentEvent(event, branch)` for delegated
runs (ADR 0135). The last receives every event a delegated subagent yields
while it runs: its thinking and text as partial events, then its tool
calls, their results and its answer, at any depth. `branch.agent` names the
subagent, `branch.path` lists the agents from the caller at the top down to
it, and `branch.callId` is the id of the caller's call that started it, so
calls running at once can be told apart. Passing it makes delegated runs
stream; the sessions store the same events either way.

#### Approval gates (`require_approval`)

A skill script run (`skills.scripts: local`) pauses the same way, without being listed: every `run_skill_script` call waits for the person's answer.

A tool can run only after a person approves the exact call
([ADR 0028](./wiki/decisions/0028-approval-gates.md)). The agent lists it:

```yaml
orchestrator:
  name: Desk
  tools: [send_email]
  require_approval: [send_email]   # names from this agent's own tools
```

When the model calls it, nothing runs: the task ends `input-required`, final.
Its status message says what is waiting ("Desk wants to run
send_email({...})") and carries a data part
`{ type: 'approval_request', approval_id, agent, tool, args }`. Answer on the
same conversation (same `contextId`; the same `taskId` works too) with the text
`approve` or `reject`, or a data part
`{ "approval": { "id": "<approval_id>", "approved": true } }`. Approved, the
call runs with the arguments shown; rejected, the model is told and answers
without it. A message that is not an answer gets the same request back,
without a model call. The paused call and its arguments are pinned, so an
approval cannot run a different call.

Gates are allowed on the orchestrator, on the subagents of a plan-dispatch
syndicate, on the agent nodes of a workflow (§6), and on a delegated
subagent, at any depth of nested delegate syndicates
([ADR 0110](./wiki/decisions/0110-pauses-inside-delegated-subagents-reach-the-turn.md)).
A delegated subagent's gate pauses the whole turn: the call that reached it
stays open, the request carries `path` (the agents from the turn's own down
to the one that asked, e.g. `["Desk", "Mailer"]`, in the data part and in
`approval.path`), and the decision goes back down to that subagent, which
runs or refuses the call and finishes before its caller continues. The same
holds inside nested syndicates
([ADR 0111](./wiki/decisions/0111-pauses-inside-nested-syndicates.md)): a
nested delegate syndicate's gates anywhere in it, a nested dispatch
syndicate's on its routes, which it classifies and runs as at the top
(`["Boss", "Team", "Ops"]`,
[ADR 0120](./wiki/decisions/0120-nested-dispatch-syndicates-route-as-at-the-top.md)),
and a nested workflow's gated agent nodes and
`ask_user` nodes when the workflow is a delegated subagent; the path then
ends at the node, e.g. `["Desk", "Writer", "Send"]`. A workflow run as a
dispatch route or as another workflow's node pauses the turn the same way
([ADR 0119](./wiki/decisions/0119-workflow-routes-and-nodes-pause-the-turn.md)),
the path running from the route or node down, e.g. `["Writer", "Send"]`.
Skill scripts (`skills.scripts: local`) on a delegated
subagent pause the same way, with `run_skill_script` as the tool
([ADR 0118](./wiki/decisions/0118-skill-scripts-and-oauth-consent-inside-delegated-subagents.md));
an agent a map node runs still may not carry them. What can be gated: an agent's registry function tools, named OpenAPI
operations and named MCP tools, not native-search sentinels. Gating an MCP tool
makes its server a requirement: while the server is unreachable, or does not
list the tool, the agent does not compile and its turn fails
([ADR 0175](./wiki/decisions/0175-a-gated-mcp-tool-needs-its-server.md)). In code, `runSyndicateTurn` returns
`status: 'input-required'` with `approval`, and the next turn's part
`approvalResponsePart(approval.id, approved)` answers it.

#### Questions (`ask_user`)

An agent can ask the person something mid-turn and wait for the answer
(`lib/runtime/questions.ts`, [ADR 0031](./wiki/decisions/0031-ask-user.md)).
It lists the tool:

```yaml
orchestrator:
  name: Desk
  tools: [ask_user]   # ask_user(question, options?)
```

When the model calls `ask_user`, the turn ends `input-required`, final. The
status message is the question ("Desk asks: Which account? (personal /
work)") with a data part
`{ type: 'input_request', interrupt_id, node, message, payload }`, where
`payload.options` lists the choices when the agent gave some. The caller's
next message on the same conversation is the answer: its text becomes the
call's result, and the agent resumes its own tool loop where it asked. A
workflow's `ask_user` node (§6, Workflows) publishes the same data part and
is answered the same way, so a client handles both alike.

`ask_user` is allowed where an approval gate is: the orchestrator, the
subagents of a plan-dispatch syndicate (a dispatch turn that answers goes
straight back to the route that asked, without the classifier), and a
delegated subagent, whose question carries `path` and whose answer goes back
down to it (ADR 0110). A workflow node listing it is a load error. In code,
`runSyndicateTurn` returns `status: 'input-required'` with `input`
(`node`, `message`, `payload`, and `path` for a delegated subagent's
question), and the next message's text answers it.

#### OAuth consent for tools

A tool that acts for the person against a third-party API reads their
delegated token with `ctx.accessToken(provider)` from the sealed credential
store ([ADR 0072](./wiki/decisions/0072-tool-credentials-sealed-per-user.md)).
When they have not granted the provider yet, the turn pauses for their
consent ([ADR 0085](./wiki/decisions/0085-oauth-consent-pauses-on-adks-credential-request.md)):

```ts
import { createA2AApp } from 'melchizedek-agents/a2a';
import { oauthConsent } from 'melchizedek-agents/tools/oauthConsent';

const consent = oauthConsent({
  providers: {
    github: {
      authorizationUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      clientId: process.env.GITHUB_CLIENT_ID!,
      clientSecret: process.env.GITHUB_CLIENT_SECRET,
      scopes: ['repo'],
    },
  },
  redirectUri: 'https://agents.example.com/oauth/callback', // as registered at the provider
  credentials: store, // storage.credentials, or credentialStore(...)
});
await createA2AApp({ /* … */ toolCredentials: { store, consent } });
```

1. **The pause.** The task ends `input-required` with the link in its status
   message and a data part `{ type: 'consent_request', consent_id, agent,
   provider, authorization_url, state, scopes }`.
2. **The grant.** The person opens the link and consents. The provider
   redirects their browser to the callback, which the server mounts at the
   redirect URI's path. The callback exchanges the code with PKCE and stores
   the grant, sealed.
3. **The resume.** Their next message on the conversation runs the paused
   call again. A message sent before the grant gets the same request back,
   without a model call.

The call may sit in a delegated subagent, at any depth (the systems_operator
template's Systems, say): the request then carries `path`, the agents from
the turn's own down to the one that asked (in the data part and in
`consent.path`), the grant is stored under the conversation's app, and the
next message resumes that subagent's call before its caller continues
([ADR 0118](./wiki/decisions/0118-skill-scripts-and-oauth-consent-inside-delegated-subagents.md)).

The call may also sit in a workflow node: an agent node's own tool, a
subagent under a node, or a node that is a nested workflow or a nested
dispatch syndicate
([ADR 0128](./wiki/decisions/0128-oauth-consent-inside-workflow-nodes.md)).
The walk pauses on the request (other branches run on), the turn ends
`input-required` with `consent` (its `path` from the node down when the
request waits below the node), and the next message after the grant
resumes that node; no node that completed runs again. An agent a `map`
node runs cannot pause the walk, so it may not declare an
`authorization_code` grant.

The callback refuses these, and stores nothing:

- a state that is replayed, tampered with or older than ten minutes;
- a provider's `error`;
- a caller who is authenticated as another user.

No token, code, client secret or verifier is written to a page, an event, a
log line or the model's context. The pending flows live in the process: run
one replica, or route the callback to the instance that paused the call. In
code, `runSyndicateTurn({ …, toolCredentials })` returns
`status: 'input-required'` with `consent`.

**From the environment (`melchizedek-serve`).** The server binary builds the
store and the consent step itself, with the clients taken from the grants the
served syndicate files declare (`auth.oauth2`, `mcp_auth`; a registry row may
name a provider they declare, never define one):

| Variable | Shape | What it does |
|---|---|---|
| `MELCHIZEDEK_CREDENTIAL_KEY` | 32 random bytes, base64 or 64 hex (`openssl rand -base64 32`) | Seals each user's tokens. Unset: no store, and an authorization-code tool answers `unavailable`. Rows live in Postgres with `DATABASE_URL`, else in process memory |
| `OAUTH_REDIRECT_URI` | `https://agents.example.com/oauth/callback` (no query) | The callback, as registered at every provider. Mounts it and lets a run ask a user to connect. Needs the key |
| `OAUTH_CALLBACK_IDENTITY` | `required` (default) or `state` | `required`: the browser that completes a grant carries the flow's user's identity, which only `A2A_AUTH=header` behind a gateway gives it. `state`: the single-use state alone binds the flow (a forwarded link can connect the wrong account) |
| `MELCHIZEDEK_OAUTH_HOSTS` | `provider=host,host;provider=host` | Which hosts each provider's tokens and client secret may be sent to. A host is a hostname, `*.domain` (subdomains only), IPv4 or `[IPv6]` |
| `MELCHIZEDEK_CREDENTIAL_HOSTS` | `VARIABLE=host,host;VARIABLE=host` | Which hosts each static credential variable a YAML sends (`bearer_env`, `api_key.env`, `client_secret_env`) may be sent to. Unset: as the YAML says, each named as unbound. Set: the whole list ([ADR 0122](./wiki/decisions/0122-static-credentials-go-only-to-hosts-the-operator-binds.md)) |

**The host allowlist** ([ADR 0114](./wiki/decisions/0114-oauth-tokens-go-only-to-hosts-the-operator-binds.md))
is the operator's binding, never the YAML's: `MELCHIZEDEK_OAUTH_HOSTS`, or
`createA2AApp({ oauthHosts: { tracker: ['api.tracker.example.com'] } })`,
which wins. Unset, an `authorization_code` grant is refused (a user's token
never goes to a host nobody bound) and a `client_credentials` grant is
allowed (its secret is the operator's, as `bearer_env`'s is). Set, it is the
whole list: every grant's provider must be on it, and its API or MCP server,
token endpoint and authorization endpoint must be that provider's hosts. A
syndicate that breaks the rule is refused when the server loads it to serve,
again when its tools compile, and every call checks the host it sends a
token to. The server refuses to start on a malformed key, allowlist or
redirect URI, or on a redirect URI without a key; `npm run doctor` reports
each of these, and a declared grant with no key or redirect URI, by name.

**The credential host allowlist** ([ADR 0122](./wiki/decisions/0122-static-credentials-go-only-to-hosts-the-operator-binds.md))
does the same for the static credentials a YAML sends: `bearer_env` and
`api_key.env` to an OpenAPI server, and `client_secret_env` to a token
endpoint. `MELCHIZEDEK_CREDENTIAL_HOSTS`, or
`createA2AApp({ credentialHosts: { TRACKER_TOKEN: ['api.tracker.example.com'] } })`,
which wins. Unset, nothing changes: each credential goes to the host the
YAML names, and the server's boot and `npm run doctor` name every variable a
served YAML sends that no binding holds (names only). Set, it is the whole
list: a variable not on it is sent nowhere, and one on it only to its own
hosts. A syndicate that breaks the rule is refused when it loads, when it
compiles, and each call (an OpenAPI call, a client-credentials token
request, a consent code exchange, a refresh) checks again and sends nothing
when refused. `MCP_BEARER_TOKENS` is not covered: it already maps each token
to its host.

#### Limits

| Setting | Default |
|---|---|
| `A2A_RATE_LIMIT_MAX` per `A2A_RATE_LIMIT_WINDOW_MS`, per client IP (POSTs) | 60 per 15 min |
| `A2A_AUTH_FAILURE_MAX` failed logins per IP per 15 min, then blocked | 30 |
| `A2A_TASK_TIMEOUT_MS` per task | 15 min |
| `A2A_MAX_CONCURRENT_TASKS` | unlimited |
| `A2A_MAX_CONCURRENT_PER_SCOPE`: tasks at once for one end user | 4 |
| `A2A_MAX_CONCURRENT_PER_CALLER`: tasks at once for one caller | unlimited |
| `max_steps` (YAML): model calls per turn, subagents included | 50 |
| `A2A_TRUST_PROXY`: proxies in front (required with `PUBLIC_URL`) | none trusted |
| `A2A_MAX_FILE_BYTES`: inline files per message (`0` refuses them) | 10 MiB |
| `A2A_BODY_LIMIT` (`createA2AApp`'s own default is 1 MB) | large enough for `A2A_MAX_FILE_BYTES` as base64, 15 MB |
| `A2A_SHUTDOWN_GRACE_MS`: SIGTERM waits for running tasks | 25 s |
| `A2A_SHUTDOWN_DELAY_MS`: of that, `/readyz` fails while requests are still served | 5 s |

The rate limit and the failed-login limit count in the process by default,
so each replica keeps its own window. With `A2A_REDIS_URL` set (and the
optional `redis` package installed) both count in Redis, one window across
every replica; in code, pass `limitStore` with
`redisRateLimitStore({ command })` from `melchizedek-agents/a2a/limits`, which
takes any client's raw-command function (node-redis `sendCommand`, ioredis
`call`). Budgets need no Redis: they are Postgres counters.

#### What is per-process

The per-agent config cache (a config change needs a restart), the
rate-limit counters and the concurrency count always live in the process. Tasks do too unless `DATABASE_URL` is set: then
Postgres holds sessions, memory, A2A tasks and budget counters, and several
replicas are safe behind one load balancer (rate limits and the concurrency
cap then apply per replica, unless `A2A_REDIS_URL` shares the rate limits).
With Postgres, a running task is leased to the
instance running it (renewed every 20 s; `taskLeaseMs`, default 60 s): if
that instance dies, another marks the task `failed` ("the server running
this task stopped") instead of a client polling it forever, and one turn
runs at a time per conversation across replicas. With Supabase only, or no
store, run one replica.

#### Posture at boot

Without `A2A_SERVER_SECRET` the server binds `127.0.0.1` only; binding
another `HOST` requires the secret or `ALLOW_UNAUTHENTICATED=true`. With
`PUBLIC_URL` set it refuses to start without the secret, with the
`.env.example` placeholder as the secret, or against an unhardened
database (unless `ALLOW_UNHARDENED_DB=true`), and until the deployment
states its posture: `A2A_AUTH` (prefer `callers` or `jwt`; `secret` lets any
holder of the secret act as any user), `A2A_SERVED_AGENTS` (a list, or `*`
for every agent) and `A2A_TRUST_PROXY` (the number of proxies in front, or
`false`). The refusal names each one missing. With durable storage it reads
`melchizedek_schema_version` and refuses to start on a database behind the
migrations it ships, naming `melchizedek-db apply` (or
`ALLOW_SCHEMA_MISMATCH=true` to start anyway); a database ahead of it only
warns, so a rolling deploy can migrate first. Storage through supabase-js
(Supabase credentials without `DATABASE_URL`) logs a deprecation notice:
set `DATABASE_URL` to the database's Postgres connection string.
Conversation content is not printed to stdout unless
`OTEL_CONSOLE_SPANS=true`.

#### Calling remote agents

A subagent with `a2a_agent_url: https://other-team.example/billing` is a
REMOTE agent, speaking A2A 1.0 or 0.3 (the card decides): the orchestrator
delegates to it as to a local subagent (one `request` argument), and in
plan-dispatch it can be a route. Its card and
endpoint pass the SSRF guard (`ALLOW_PRIVATE_A2A=true` for local hosts);
credentials come from `A2A_AGENT_TOKENS`, a JSON map of host → bearer
token or host → headers, sent only over https (or to loopback). The same
local conversation keeps talking to the same remote conversation.

#### Deploying

`Dockerfile` builds the compiled server and runs it as a non-root user with
a health check; `compose.yaml` adds optional Ollama and Phoenix (traces).
Every release also publishes it as `ghcr.io/jhwadman/melchizedek-serve:<version>`
for linux/amd64 and linux/arm64, with a build-provenance attestation; the
release carries the digest (`melchizedek-serve-v<version>.digest`), and a
deployment should pull by that digest. The image needs no agents directory:
`MELCHIZEDEK_AGENT_YAML` carries the syndicate file base64-encoded and serves
it as `MELCHIZEDEK_AGENT_ID` (`agent`), or `A2A_REGISTRY_AGENTS` loads it from
the registry.

```bash
docker run -p 4000:4000 -e A2A_SERVER_SECRET=… -e GOOGLE_GENAI_API_KEY=… \
  -e MELCHIZEDEK_AGENT_YAML="$(base64 < agent.yaml)" ghcr.io/jhwadman/melchizedek-serve@sha256:…
```

`npx melchizedek-db print|apply|status` installs and checks the database.
Set `PUBLIC_URL`, `A2A_SERVER_SECRET`, `A2A_AUTH`, `A2A_SERVED_AGENTS`,
`A2A_TRUST_PROXY` and the provider keys from your secret manager; give the orchestrator's stop timeout at least
`A2A_SHUTDOWN_GRACE_MS`. On SIGTERM the server first fails `/readyz` and
keeps serving for `A2A_SHUTDOWN_DELAY_MS` so the load balancer deregisters
it, then closes the listener and drains running tasks for the rest of the
grace period; point the readiness probe at `/readyz`, which also fails while
durable storage does not answer. `MELCHIZEDEK_DOTENV=off` makes every bin
ignore `.env` files and run on its environment alone.

#### Backups

Everything durable is in the one Postgres you point the server at:
conversations (`adk_sessions`, `adk_session_events`), long-term memory
(`adk_memory_facts`), the telemetry ledger, the agent registry and its
versions, A2A tasks, the task tools' lists and the budget counters. The
engine takes no backups of it; back it up as you would any production
database, with your provider's scheduled backups or point-in-time recovery
(RDS and Cloud SQL automated backups; on Supabase, a paid plan, since the
Free plan has none).

What a backup protects is the history. The rest can be rebuilt: the schema
with `npx melchizedek-db apply`, and registry agents by republishing their
YAML files. Without a backup, lost conversations, memory and ledger rows
stay lost.

A logical backup works on any provider and is worth having beside its
snapshots. Use a `pg_dump` at least as new as the server, and the
schema the tables live in (`public`, or `MELCHIZEDEK_DB_SCHEMA`):

```bash
pg_dump --schema=public --no-owner --no-privileges -Fc -f melch.dump "$DATABASE_URL"
# restore into a new database that has pgvector:
psql "$TARGET_URL" -c 'CREATE EXTENSION IF NOT EXISTS vector'
pg_restore --no-owner --no-privileges -d "$TARGET_URL" melch.dump
npx melchizedek-db status    # with DATABASE_URL=$TARGET_URL: schema version and counts
```

Test the restore, not just the dump: restore into a scratch database and
compare row counts per table with the source. Two things a backup changes:

- **Erasure.** `DELETE /memory` removes a scope from the live database, not
  from backups taken before it. Keep backup retention as short as your
  recovery needs allow. After a restore, re-run any erasures made since the
  backup was taken. The server logs each one with its scope (`Erasure for
  scope …`); keep those lines for as long as you keep backups, since a
  platform's log retention is usually shorter. The same holds for the
  telemetry dead-letter spool (`outputs/telemetry-deadletter.ndjson`), which
  holds ledger rows only while the database was unreachable: replay it
  (`npm run telemetry:replay`) before honouring an erasure, then delete it.
- **Secrets.** A dump holds every conversation in clear text. Encrypt it at
  rest and give it the same access rules as the database.

#### The agent registry

A file is the default home of a syndicate. The registry is for a definition
an operator changes without a redeploy: `registry:<id>` loads it, and so does
a bare id listed in `A2A_REGISTRY_AGENTS`. It lives in two tables (migration
`0005_agent_registry.sql`):

- `adk_agent_registry` — one row per id, the active definition. The server
  reads only this table.
- `adk_agent_registry_versions` — every definition an id has held, numbered
  per id, with its config hash, author, note and publish time. It is
  append-only: updates and deletes are refused.

The database records a version on every write to the active table, whoever
makes it, so history does not depend on the tool. Writing a definition an id
already held re-activates that version rather than duplicating it, which is
how a rollback works.

```bash
npx melchizedek-registry publish config/agents/desk.yaml desk --note "tighter triage"
npx melchizedek-registry versions desk        # * marks the active version
npx melchizedek-registry diff desk 3          # v3 against the active version
npx melchizedek-registry rollback desk 3 --note "v4 misroutes refunds"
npx melchizedek-registry retire desk --yes    # stop serving; history stays
```

The server reads the registry from the database its storage is on: over
`DATABASE_URL` when it is set (any Postgres with the migrations, in
`MELCHIZEDEK_DB_SCHEMA` when that names a private schema), else over the
Supabase API with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
`melchizedek-registry` reaches it the same way, `DATABASE_URL` first, and
the library's functions take either a supabase-js client or a `pg.Pool`
(`postgresRegistryReader(pool)` is the read side, which `postgresStorage`
supplies as `registry`).

`publish` and `rollback` validate against the same schema the loader uses
before anything is written. The author recorded is
`MELCHIZEDEK_REGISTRY_AUTHOR`, else the local user name; a direct write
records the database role. `registry:<id>@<version>` loads one stored
version (as the boot syndicate or from code), so a version can be tried
before it is activated; the HTTP routes accept only active ids. A running
server caches each agent for its lifetime: **restart it after a publish or
a rollback.** The library is `melchizedek-agents/registry`.

A syndicate is versioned as a unit. `publish` reads every nested
`yaml_reference` the definition reaches (nested ones of nested ones too) from
the agents root, validates each, and stores them with it under
`bundled_references` (and the decision files they name under `bundled_decisions`); the server loads nested syndicates of that version from
the bundle, never from files that may have changed since. Change a nested file
and the parent changes only when it is published again. `--no-bundle` stores
the references bare, to resolve from files at run time; a version published
before bundling existed behaves that way too.

### MCP server mode (`melchizedek-mcp`)

`npx melchizedek-mcp` (clone: `npm run mcp:serve --`) serves syndicates as
MCP tools, so Claude Code, Codex or any MCP client asks a syndicate the way
it calls any other tool ([ADR 0125](./wiki/decisions/0125-syndicates-as-mcp-tools.md)).
Each syndicate is one tool named after its file (`research_desk.yaml` is
`research_desk`), described by its orchestrator's `description`, taking
`{ message, session_id? }`. The result is the turn's answer, then a line with
the `session_id`; pass it back to continue the conversation, omit it to start
a new one. An answer declared by an output schema (or JSON mode) is also
returned as `structuredContent.output`. One more tool, `melch_resume
{ session_id, approve?, answer? }`, answers a turn that paused.

Which syndicates: `--syndicate <id>` (repeatable; a bare id also finds the
shipped `examples/` and `templates/`), else every YAML at the agents
directory's root (`--agents-dir`, `MELCHIZEDEK_AGENTS_DIR`, else
`./config/agents`).

**Claude Code** (stdio, run from the project, which holds `.env` and
`config/agents/`):

```bash
claude mcp add melch -- npx melchizedek-mcp --syndicate research_desk
# not installed in the project:
claude mcp add melch -- npx -y -p melchizedek-agents melchizedek-mcp --syndicate research_desk
# a remote server over Streamable HTTP:
claude mcp add --transport http melch https://mcp.example.com/mcp --header "Authorization: Bearer $MCP_SERVER_SECRET"
```

A turn can run for minutes: raise Claude Code's tool timeout with
`MCP_TOOL_TIMEOUT` (ms) when a syndicate needs longer than its default. The
server sends progress notifications while a turn works.

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.melch]
command = "npx"
args = ["-y", "-p", "melchizedek-agents", "melchizedek-mcp", "--syndicate", "research_desk"]
cwd = "/path/to/your/project"
tool_timeout_sec = 900

# or a running HTTP server:
# [mcp_servers.melch]
# url = "http://127.0.0.1:4100/mcp"
# bearer_token_env_var = "MCP_SERVER_SECRET"
```

**Pauses.** A turn that stops for a person returns `status: input-required`
with what is waiting and the `session_id`, and nothing has run:

| Waiting for | The result says | Resume with |
|---|---|---|
| an approval (`require_approval`) | the agent, the tool, its arguments | `melch_resume { session_id, approve: true \| false }` |
| a question (`ask_user`) | the question and its options | `melch_resume { session_id, answer }` |
| an OAuth grant | the provider and the authorization URL | `melch_resume { session_id }` once the person has granted it |

An approval is answered only through `melch_resume`'s explicit `approve`: a
message that reads "approve" on the syndicate's own tool repeats the request.
The server never approves anything itself. Resumes run through the same path
an A2A answer does, so a call paused inside a delegated subagent, a dispatch
route or a workflow node resumes where it paused.

**Transports.** stdio is the default; every log line goes to stderr, so stdout
carries only the protocol. `--http` serves Streamable HTTP at `/mcp`
(stateful sessions, `Mcp-Session-Id`), on `127.0.0.1:4100` (`--host`,
`--port`, `MCP_HOST`, `MCP_PORT`). On loopback the Host header must name
loopback (DNS rebinding). Beyond loopback the bin refuses to start without
`MCP_SERVER_SECRET` (32 characters or more), which every request then
presents as `Authorization: Bearer`; `MCP_ALLOWED_HOSTS` names the Host
values it answers, `MCP_TRUST_PROXY` the proxies in front. Requests are
limited to `MCP_RATE_LIMIT_PER_MINUTE` (240) per IP, and failed
authentications to 30 per 15 minutes per IP. `X-User-Id` scopes an HTTP
caller's sessions and memory as on the A2A server; a stdio client's scope is
`MCP_USER_ID` (default `default`).

**The same turn as A2A.** Each tool call is one task through the A2A
executor: budgets (`A2A_BUDGETS`), the concurrency caps
(`A2A_MAX_CONCURRENT_*`), one turn at a time per conversation, the deadline
(`A2A_TASK_TIMEOUT_MS`), guards, the ledger, the task record and memory
ingestion. MCP's `notifications/cancelled` cancels the turn. `DATABASE_URL`
keeps sessions, memory, turn locks, the audit trail and tool credentials in
Postgres; without it they live in process memory. The OAuth consent callback
is mounted on `--http` when `OAUTH_REDIRECT_URI` is set; stdio serves none.

**Authoring tools.** Over stdio, and over `--http` with `--authoring`, the
server also serves two tools over the agents directory's files:
`melch_validate { file }` checks one file as `melchizedek-agents validate`
does and returns `{ file, ok, problems, warnings }`, and `melch_describe
{ name }` returns what an application needs to call that agent, `{ name,
description, agents: [{ name, model, tools }], env, output_schema? }`
(`env` holds variable names, never values). `file` and `name` resolve inside
the agents directory, symlinks included, or are refused. An agent file whose
tool name would be `melch_validate`, `melch_describe` or `melch_resume` is
skipped with a line on stderr. With no agent files, or none that loads, the
server starts with no agent tools, so an MCP config written before the first
agent file still connects.

In your own process: `createMcpServer({ syndicates, authoring?, agentsDir?, ... })`
from `melchizedek-agents/mcp`, then `serveMcpStdio(mcp)` or
`mcpHttpApp(mcp, { secret })`. `authoring` is off unless set.

### Plan-dispatch routing (`dispatch:`) — the second orchestration method

A syndicate that declares a `dispatch:` block stops delegating and
starts **dispatching**. The two methods differ in who speaks to the
user:

| | DELEGATE (default) | PLAN-DISPATCH (`dispatch:` present) |
|---|---|---|
| Subagents are | tools on the orchestrator | plain configs the server selects from |
| Orchestrator holds | subagent tools, no `output.schema` | an `output.schema`, no subagent tools |
| Routing decision is | implicit in which tool it calls | an explicit value in code |
| The final answer comes from | the orchestrator re-emitting the answer | **the specialist itself** |
| LLM calls per request | classify + specialist + relay | classify + specialist |

```yaml
dispatch:
  default_route: "Generalist"          # fail-static target; must be a declared subagent

orchestrator:
  name: "Triage"
  model: "gemini-3.5-flash-lite"
  instruction: |
    Name exactly ONE specialist for this message. ...
  output:
    mime: "application/json"
    schema:                            # the router's schema; dispatch gives it no subagent tools
      type: "OBJECT"
      properties:
        route:  { type: "STRING", description: "Exact specialist name" }
        reason: { type: "STRING", description: "≤8 plain words for the waiting user" }
      required: ["route"]
```

**Why it exists.** In DELEGATE mode the orchestrator receives the
specialist's answer as a tool response and must re-emit it to close the
turn. That relay is a full LLM call whose only job is copying text it is
forbidden to edit, and it is the least reliable step in the chain — in
production it has finished with zero output tokens (a blank reply) and
emitted the bare tool name in place of a 2,599-character answer.
Plan-dispatch has no relay turn to fail, and the classifier's output
shrinks from a whole relayed answer to ~15 tokens of JSON.

**Why the classifier is tool-less.** An agent that holds an
`output.schema` ends its turn on that JSON. The router's JSON names a
route for code to run, so the router holds no subagent tools, and the
hand-off happens in code, where it can be logged, traced, and streamed
to the user as progress. This is a choice of method, not a limit of the
engine: an orchestrator may hold an `output.schema` beside its subagents,
delegate, and answer in the schema itself
([ADR 0109](./wiki/decisions/0109-structured-output-beside-tools.md));
under ADK, before 1.0.0, an orchestrator holding both deadlocked (see
`config/agents/examples/critic.yaml`'s header). Choose plan-dispatch when
the answer is the specialist's, and a schema on the orchestrator when the
answer is its own structured judgment of what its team returned
(`config/agents/examples/structured_critic.yaml`).

**Sessions.** Every *route* runs in the shared `<contextId>` session, so
one transcript accumulates across routes and long-term memory ingests
real answers instead of a relay copy of them. Sharing the session is
necessary but not sufficient: a stored event is rendered by comparing
`event.author` against the agent now running (the rule ADK had, which the
engine's loop keeps), and under plan-dispatch
every route is its own root agent, so the whole history fails that
comparison and `convertForeignEvent` rewrites it to `role: "user"`
prefixed "For context:". A route reading the raw shared session
therefore receives the thread as one undifferentiated user monologue —
with the previous route's private `thought:` reasoning cloned in as user
speech and raw tool payloads inlined beside it. Routes read the session
through `ProjectedSessionService` (`lib/session/transcript.ts`) instead:
past agent turns are re-authored to the running agent so they survive as
real `role: "model"` turns, labelled `[XScout]` when another desk spoke,
with thoughts and tool traffic dropped. Writes still land on the real
session, which keeps everything.

Both ceilings on that projection are bounds the prompt cannot escape:
40,000 characters of history AND 16 turns, whichever binds first. The turn
cap is not redundant — a thread of short exchanges fits 43 turns inside the
character budget, and 43 turns of history to answer one question is
attention cost no byte budget describes.

The stored row is trimmed on the way out, by `trimEventForStorage`. It has
exactly two readers and neither touches Gemini's opaque `thoughtSignature`
blobs or tool-result payloads: the projection drops thought parts and tool
traffic before any prompt, and the memory service's `serializeEvents` walks
`part.text` alone. Measured across 128 live sessions those two fields were
~90% of every byte stored (`thoughtSignature` alone 73.3%), so they are
stripped from the SERIALIZED COPY — the live in-memory session keeps them,
or the agent's own tool loop breaks mid-turn. An elided tool result keeps
its `id` and `name` and gains a size marker, because the loop pairs
calls to responses by id and a widowed half breaks the history. 21.72 MB → 4.88 MB; existing
rows shrink retroactively on their next write. Note the constraint this
rests on: dropping the signature is safe only because stored events are
never replayed to a model. The quadratic upload is untouched — `append`
on the Supabase store still rewrites the whole array per event (Postgres
keeps one row per event) — and is the next lever if row size
returns.

The classifier does not write to that session — its JSON verdicts would
be read as conversation by the next specialist — but it must still SEE
it, or it cannot tell a follow-up from a standalone remark. It runs in a
per-request in-memory session and receives `renderTranscriptDigest`, a
compact both-sides summary of the exchange, above a
`--- MESSAGE TO CLASSIFY ---` marker. It used to get a durable
`<contextId>::route` lane of its own instead, holding only the user's
messages and its own verdicts; that made every rule about follow-ups and
redos unusable, and left holes wherever a `route_overrides` hit skipped
the classifier entirely.

**Fail-static.** Malformed JSON, an unknown route name, an empty
payload, or a classifier that errors outright all resolve to
`default_route` and still answer the user — routing is an optimisation,
answering is the contract. `default_route` must therefore name a
specialist that can handle anything. The whole resolver is pure; the
contract lives in `lib/dispatch.ts`.

**Telemetry.** The chosen route is published as a
`[STATUS] Routed to <Name> — <reason>` progress event before the
specialist runs, so an A2A client can show a waiting user what is
happening. The `reason` field is written for that reader, not for logs.

Implemented in `runSyndicateTurn`, so every surface honours it: the A2A
server, the CLI runner (`scripts/syndicate_chat.ts`), the worker and the
evals.

**Nested.** A `yaml_reference` to a plan-dispatch syndicate runs as it
runs at the top, as a turn of its own on its own conversation, wherever
it appears
([ADR 0120](./wiki/decisions/0120-nested-dispatch-syndicates-route-as-at-the-top.md)):
its classifier picks one of its routes, and the route's final text is
what its caller gets: the tool's answer as a DELEGATE subagent, the turn's
answer as a plan-dispatch route, the node's output as a workflow node. The
classifier's JSON never reaches its caller. It runs under the turn's
`max_steps`, deadline and cancel; its guards run once, on the answer at the
top; its OAuth grants are stored under the root's app. An approval, an
`ask_user` question or an OAuth consent on one of its routes, or inside a
route's own delegation, pauses the whole turn with the path (e.g.
`["Boss", "Team", "Ops"]` delegated, `["Team", "Ops"]` as a route), and
the answer resumes that route without classifying again, as a workflow
node too. Its
conversation is filed at `<app>/<caller>/<entry>` when delegated, at
`<app>/route:<route>` as a route and at `<app>/node:<node>` as a node. A
route that carries the entry's own name, a `map` over one, and a reference
chain below it that reaches itself are refused by name before any model
call.

### Workflows (`workflow:`) — the third orchestration method

A syndicate that declares a `workflow:` block is a **graph**. Its agents
are the nodes; `edges` says what runs after what, and on which route;
nothing delegates and nothing classifies. It is for the shape the other
two methods cannot express: run these two at once, join what they
produce, edit it, ask the person, then publish.

```yaml
workflow:
  edges:
    - [START, Planner, { article: [Writer, Checker], default: Answerer }]
    - [[Writer, Checker], Both, Editor, Confirm, Publisher]
  nodes:
    Planner: { route_key: "kind" }                 # an agent: modifiers only
    Both:    { join: true }                        # waits for every predecessor
    Editor:  { retry: { max_attempts: 2 } }
    Confirm: { ask_user: "Publish this draft? Reply yes, or say what to change." }
```

**Edges.** Each entry is a chain. `START` opens at least one chain. A
name is an agent or a declared node; a list of names fans out (after one
node) or fans in (before one node); a map `{ <route>: <node or nodes>,
default: <node> }` ends a chain and routes on the output of the node
before it — the `route_key` property of a JSON output (an agent with an
`output.schema`), else the trimmed text — with `default` catching what no
key matched. Every node receives the previous node's output as its
message; a join hands on `{ <predecessor>: <output>, … }`.

**Nodes.** `workflow.nodes` declares the nodes that are not agents, each
exactly one kind: `join: true`; `map: <Agent>` (runs the agent once per
item of a list input, concurrently, `max_parallel` at a time, and outputs
the list of results); `tool: <registry name>` (runs the tool with the
node input as its arguments); `decision: <file>` and `ask_user:
"<question>"` (both below). An entry
named after an agent carries modifiers only: `route_key`, `retry`
(`max_attempts`, `initial_delay`, `max_delay`, `backoff_factor`, in
seconds; `jitter`, the backoff's randomness, 0 for none; `exceptions`,
the error names to retry on, every error when absent) and `timeout`
(seconds), which any node but a `map` may carry. A map's items run under
the mapped agent's own `retry` and `timeout`, so a `map` entry refuses
both and the load error names the agent's entry instead.

**A decision.** `decision: decisions/<name>.yaml` runs a decision file
(§5) on the node input. Its output is an object: each question's value
by name, `decision` (the full result, with probabilities) and `input`
(what was decided on, so the agent after it can read the message). To
route on an answer, set `route_key` to the question's name; the map's
keys are then its answers (`true` and `false`, an option, or a level),
and the output adds the `route` taken:

```yaml
workflow:
  edges:
    - [START, Triage, { billing: Billing, technical: Technical, unsure: Clarify, default: FrontDesk }]
    - [Clarify, FrontDesk]
  nodes:
    Triage: { decision: decisions/support_triage.yaml, route_key: department }
    Clarify: { ask_user: "Is this about a charge, something not working, or something else?" }
```

An answer below its question's `min_confidence` takes the `unsure` route,
or `default` when there is none; the map must have one of the two. The
file is loaded before the first node runs, and a missing file, a question
it does not ask, a key that is not one of its answers, or an answer with
no route and no `default` stops the turn there. Worked example:
`examples/support_desk.yaml`. A registry version carries its decision
files in `bundled_decisions` and decides from those.

**The pause.** An `ask_user` node ends the turn `input-required`
(`result.input`: the node, the question, and what it was asked about).
The next message on the conversation is the answer: the node's output
becomes `{ "reply": <the answer>, "input": <what it received> }` and the
graph resumes where it waited. `melchizedek-chat` prints the question
and takes the next line; the A2A server ends the task `input-required`
with a data part `{ type: 'input_request', interrupt_id, node, message,
payload, schema }`, and the client's next message on the same
conversation resumes it. A later message after the graph has finished
starts it again from `START`.

**What a node sees.** Unless its YAML sets `includeContents`, a node
agent sees only its input — not the conversation, not the other nodes —
which is what makes a graph legible: each agent's input is one value a
person can read in the trace. Every node runs in the shared session, so
`memory_system: long-term` would ingest node inputs as user turns;
`internal-only` is the sensible default for a workflow.

**Failure.** A node's error is not the turn's: a node with `retry` tries
again (the attempt is recorded in `answer.nodeErrors`), and a node that
gives up fails the turn with `NODE_FAILED` naming it. `max_steps` and
the deadline cap the whole graph as they cap any turn.

**Approval gates.** A tool in a node agent's `require_approval` pauses
that node, and the graph with it: the turn ends `input-required` with
`result.approval`, as any approval does, and the next message, the
person's decision, resumes the node's own run, which runs or refuses the
pinned call once and walks on. Any other message repeats the request and
runs nothing. Skill scripts (`skills.scripts: local`) on a node agent
pause the same way, each `run_skill_script` call waiting for its approval,
with the minimal script environment of ADR 0086. The schema refuses a gate or skill scripts on an agent a `map`
node runs.

**Nested.** A `yaml_reference` to a workflow syndicate runs the whole
graph, under the entry's name and description, wherever it appears: as a
DELEGATE subagent its last output is the tool's answer; as a plan-dispatch
route it is the turn's answer, and the conversation keeps the message and
that answer; as a node of another workflow it is the node's output. The
graph's events are kept in the entry's own session, filed under the agent
path and its kind (`<app>/route:<route>`, `<app>/node:<node>`; a session
an earlier release filed under `<app>/<entry>` or the entry's name alone is
still continued). Wherever it
runs, an `ask_user` node or a gated agent node inside it pauses the whole
turn with the path down to that node, and the answer resumes the graph
([ADR 0111](./wiki/decisions/0111-pauses-inside-nested-syndicates.md),
[ADR 0119](./wiki/decisions/0119-workflow-routes-and-nodes-pause-the-turn.md)).
A `map` over one is refused by name.

**Not yet.** Remote `a2a_agent_url` subagents are refused inside a
workflow by the schema. An `ask_user` tool on a node agent is refused
too: use an `ask_user` node. The records are [ADR 0030](./wiki/decisions/0030-workflow-graphs.md),
[ADR 0098](./wiki/decisions/0098-workflow-subagent-and-node-approvals.md) and
[ADR 0106](./wiki/decisions/0106-nested-workflow-routes-nodes-and-node-skill-scripts.md);
the turn is `lib/workflow/turn.ts`, on the engine's own scheduler
([ADR 0095](./wiki/decisions/0095-native-workflow-turn-drains-through-the-adk-reader.md)),
and `lib/workflow.ts` holds the `workflow:` block's contract. A conversation paused inside an agent node on anything
but an approval, or inside a map item, fails the next turn with
`RESUME_UNSUPPORTED`.

## 7. Extending the framework

**Call a model directly (no syndicate)**: the YAML layer is a convenience,
never a requirement. `scripts/direct_call.ts` (`npm run demo:direct`) is
the canonical minimal block on the engine's model contract:
`resolveAdapter(modelId)` from `melchizedek-agents/model`, then
`adapter.generate({ model, system, messages, stream })`, reading partial
and final responses. The id's prefix picks the provider (`gemini-*`,
`claude-*`, `gpt-*`, `grok-*`, `kimi-*`, `deepseek-*`, `jev-*`, `ollama/*`), the key comes from
the environment. A turn
with tools, sessions and telemetry is `runSyndicateTurn`.

**Add a syndicate**: create `config/agents/<name>.yaml` — copy the
closest starter-pack file from `config/agents/examples/` or start from
`syndicateSchema.yaml` — then `npm run chat:syndicate -- --syndicate
<name>`. No code changes. The loader checks the root first, then
`examples/`, so your syndicate and the starter pack never collide.

**Add a tool**: write a `defineTool` contract in `lib/tools/` (name,
description, zod schema, execute), register the name in
`lib/toolRegistry.ts` (or call `registerTool` from your own code),
reference it from YAML. The native loop runs the contract as it is; see
`wiki/tools/tool-contracts.md`. `registeredTools()` (from the main entry or
`melchizedek-agents/tools`) lists every tool a YAML can name now, sorted, as
`{ name, description, kind, condition? }`: `function`, `provider` (run by
the model's provider: `web_search`, `url_context`, …), `instruction`,
`toolset`, or `conditional` with what must hold (`run_code`:
`MELCHIZEDEK_CODE_SANDBOX=on`). The two image tools are the worked
examples — including why binary data forces function tools over
subagents, and how a tool signature can enforce an epistemic rule (the
blind inventory).

**Add a provider**: follow `claudeAdapter.ts` (SDK-based, key-gated, a
`ModelAdapter` on the engine's model contract) or, for a chat-completions
API, `ollamaAdapter.ts` (fetch-based, keyless: a `ChatCompletionsAdapter`
subclass), and register it behind a model-id prefix.

**Point an agent at an MCP server**: set `mcp_server_url:` on a
subagent. `scripts/demo_mcp_server.ts` is a complete server to copy —
tool definitions, SSE wiring, and persistent state in ~250 lines.

**Use the package from a coding agent, from one command**:
`npx melchizedek-agents <subcommand>` is the entry named for the package,
so `npx` needs no `-p`. It runs the other bins' scripts in-process: `init`,
`doctor`, `serve`, `mcp`, `skills`, `db`, `registry` and `setup` take the
same flags as `melchizedek-<name>` (`serve` is `melchizedek-serve`, `mcp`
is `melchizedek-mcp`, `skills` is `melchizedek-skills`); `--help` lists
them, and an unknown subcommand exits 2.

- `connect` writes, inside the current folder only: the agent skills into
  `.claude/skills/` and `.agents/skills/` (as `skills install` does), a
  `melchizedek` MCP server entry launched as `npx -y -p melchizedek-agents
  melchizedek-mcp` in each chosen agent's project config, and the
  `AGENTS.md` block. `--for <list>` picks whose config: `claude`
  (`.mcp.json`), `codex` (`.codex/config.toml`), `antigravity`
  (`.agents/mcp_config.json`), `opencode` (`opencode.json`, under
  `mcp.servers`), `cursor` (`.cursor/mcp.json`), `gemini`
  (`.gemini/settings.json`); the default is the first four. A JSON config
  is merged and its other servers kept; an identical `melchizedek` entry
  is `unchanged`, a different one is skipped unless `--force`, and a file
  that does not parse is left alone and reported. The Codex file is edited
  as text: the `[mcp_servers.melchizedek]` block is appended unless a line
  with that header is already there, in which case the file is skipped.
  Nothing is written through a symlink. `--no-mcp`, `--no-agents-md`,
  `--dry-run` (prints `would write <path>`). Each path is printed as
  `wrote`, `unchanged` or `skipped <path>: <reason>`, then the sentence to
  say to the agent; it exits 1 only when nothing could be written.
- `run <agent> [flags] -- "message"` is `melchizedek-chat --syndicate
  <agent>`. With a message the chat runs one turn; `--json` prints one
  object on stdout and nothing else, `{ status, text, session_id,
  approval?, input?, consent?, error?: { code, message }, usage? }`, each
  field as `runSyndicateTurn` returns it. A failure before any turn prints
  `{ status: "failed", error }` with the code `MISSING_KEY`, `NOT_FOUND`,
  `INVALID_CONFIG`, `LOAD_FAILED` or `STARTUP_FAILED`. Exit codes: 0
  `completed`; 2 a usage error (an unknown `--flag` before a bare `--`,
  `--json` without a message) or `input-required` (an approval, a question
  or an authorization waits); 1 anything else. The run closes its MCP
  connections and ends on its own. `--session <id>` continues a
  stored session and needs Supabase sessions (`SUPABASE_URL` and
  `SUPABASE_SERVICE_ROLE_KEY`, and `memory_system` `session-only` or
  `long-term`); on in-memory sessions it exits 2. `melchizedek-chat
  --help` lists the flags.
- `validate [file|dir] [--json]` checks agent files the way the loader
  will: the YAML, the syndicate schema, every nested `yaml_reference` and
  every decision file, with no environment and no model call. The default is the agents
  folder's root files; a file outside the agents folder resolves its
  references beside itself. Each problem is printed as the validator words
  it, `path — message`, and any problem exits 1. `--json` prints `{ files:
  [{ file, ok, problems }] }`. Two things that load but run only on the
  machine that wrote them are warnings that never fail a file (on stderr
  under `--json`): an MCP server url on `127.0.0.1:7318`, and an absolute
  `skills.dir`.

**Teach your coding agent the framework**: `skills/` holds thirteen Agent
Skills (the open SKILL.md standard — a directory per skill, `name` and
`description` frontmatter) that give Claude Code, Codex, Antigravity,
Cursor, OpenCode or Gemini CLI the catalog of syndicates and the procedures in
this document: `melchizedek` (find and run, delegate a task),
`melchizedek-author`, `melchizedek-serve`, `melchizedek-integrate`
(call a served agent from an application), `melchizedek-deploy`,
`melchizedek-memory`, `melchizedek-models`, `melchizedek-scribe`, and
five onboarding skills
that route a person by the credentials they have — `melchizedek-onboard`
(the triage) and `melchizedek-onboard-local`, `-keys`, `-cloud` and
`-serve` (the authentication levels each owns). `npx melchizedek-skills
install` copies them into `.claude/skills/` and `.agents/skills/` of the
current project (`--for claude,codex,cursor,opencode,gemini,agents,all`,
`--global`, `--dir <path>`, `--only <names>`, `--force`, `--dry-run`;
`npm run skills:install` in a clone). The installer (`lib/skills.ts`)
copies only from the package's own `skills/` directory, follows no
symlinks, never writes through one, and never overwrites a differing file without `--force`. The
onboarding skills are short procedures written by hand that print their
facts from `melchizedek-setup --level <id>`; every other SKILL.md body was
written by the Scribe syndicate (`config/agents/examples/scribe.yaml`)
from a brief of facts and reviewed by a person; `skills/README.md`
records the procedure.

## 8. Security notes

- **Secrets** live in `.env` only; `.env.example` is the
  template and ships no values (placeholders are ignored if copied in).
  Nothing in the repo ships a key. Report vulnerabilities per SECURITY.md.
- **Database**: default Supabase leaves `public`-schema tables readable
  by the anon key over REST. `db/hardening.sql` enables deny-by-default
  RLS and revokes anon/authenticated privileges on every table it finds:
  `adk_sessions`, `adk_memory_facts`, and — where they exist — the
  optional `adk_telemetry` sink and `adk_agent_registry` with its version
  history (an unprotected registry is worst of all: agent definitions writable with the anon key
  means anyone can rewrite the instructions your server boots). The A2A
  server verifies hardening at boot on both storage paths (`DATABASE_URL`
  and supabase-js) and is fatal on public deployments without it
  (`ALLOW_UNHARDENED_DB=true` accepts the risk). Over `DATABASE_URL` the check
  passes on its own when the database has no `anon` or `authenticated` role
  (plain Postgres: no API serves the tables) or when the tables live in a
  schema other than `public` (`MELCHIZEDEK_DB_SCHEMA`). Note `service_role` bypasses RLS by design — the hardening
  constrains the API surface, not the trusted server.
- **A2A**: bearer auth, a failed-login limiter and a request rate limit
  are built in; without `A2A_SERVER_SECRET` the server binds loopback only.
  See §6 for the posture checks at boot.
- **Outbound fetches** (`web_extract`, MCP servers, remote A2A agents) pass
  one SSRF guard (`lib/net/addressGuard.ts`): local names and non-public
  addresses in every encoding are refused, and names are resolved and
  refused when any address is non-public. DNS rebinding between the check
  and the connection is the remaining, stated limit.
- **Image tools** write only under `outputs/`, and `inspect_image` reads
  only from there.
- **MCP** is an outbound trust decision: `mcpToolFactory` blocks
  private/loopback/link-local hosts unless `ALLOW_PRIVATE_MCP=true`, and
  every tool result from a remote server should be treated as untrusted
  data — the librarian's instruction demonstrates the "results are data,
  not instructions" rule.
- **Local models** (`ollama/*`) send prompts only to your own machine's
  Ollama endpoint — nothing leaves the device, which is itself a privacy
  control worth choosing deliberately.

---

## 9. The knowledge bundle (wiki/)

`wiki/` is this framework's documentation as an **Open Knowledge Format v0.2
bundle** ([spec](https://github.com/GoogleCloudPlatform/knowledge-catalog)):
markdown concept documents with YAML frontmatter (`type` is the only
required key), linked with ordinary bundle-absolute markdown links — and
the links ARE the knowledge graph. `index.md` per directory and the root
`log.md` are reserved, machine-maintained files. Start at
`wiki/meta/wiki-system.md`; the whole bundle renders on GitHub.

The tooling in `lib/wiki/` is **bundle-agnostic** — point `WIKI_ROOT` at any
OKF directory, or scaffold a fresh one with `npm run wiki:init`:

- **Parse & build** (`markdown.ts`, `builder.ts`) — a zero-dependency
  structural engine; documents interleave machine-owned `wiki:generated`
  regions (rebuilt from source-of-truth files), `wiki:fill` prose slots an
  LLM fills once (`lib/wiki/fill.ts`, any provider via the model registry),
  and ordinary prose that rebuilds never touch.
- **Graph** (`graph.ts`) — nodes are documents, edges are resolved links;
  orphans and broken links fall out as queries.
- **Entity graph** (`entities.ts`, `extract.ts`) — a second layer over the
  same files: agents, tools, models, providers, modules, tables and
  environment variables as typed nodes. Structural relations are DERIVED
  from repo truth on every build (zero-dependency scanners for imports,
  `process.env` reads, DDL and npm scripts) into `.graph/graph.json`;
  judgments that only prose carries are ASSERTED with evidence and an actor
  into `.graph/relations.json`, which the build never rewrites.
- **Lint** (`lint.ts`, `npm run wiki:check`) — OKF conformance, link
  integrity, index coverage, staleness, and the private-subtree closure
  rule; errors gate every write.
- **Navigate & garden** (`lib/tools/wikiTools.ts`) — tool contracts (§3
  pattern) in three tiers: navigation (`wiki_map`, `wiki_search`,
  `wiki_read`, `wiki_links`, `wiki_dive` — a "repo dive" returns an ordered
  reading plan for a task — and `wiki_graph`, which answers the relational
  questions documents cannot: who calls this tool, what needs this key, how
  do these two connect), the gated writes (`wiki_save` — lint-validated,
  path-jailed, auto-updates the directory index and `log.md`; `wiki_relate`
  — one evidenced relation, refusing anything the build derives), and
  agentic composites (`wiki_query`, `wiki_garden` — one-shot agents with
  citations and honest actor attribution in frontmatter provenance).

Serving: syndicate agents declare the navigation/write tools by name
(`config/agents/examples/scriptorium.yaml` works the prose,
`config/agents/examples/cartographers.yaml` the graph — `npm run syndicate:scriptorium`,
`npm run syndicate:cartographers`); outside MCP clients get all ten from
`npm run mcp:wiki` (loopback SSE on `:8933`). Trust is explicit in
frontmatter: `generated.by` records who wrote a document (`human:<id>`,
`process:<id>`, or `<producer>/<model>`), and only a `human:` entry in
`verified` makes it human-reviewed.
