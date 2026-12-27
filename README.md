# melchizedek-agents

A multi-model, multi-agent orchestration framework with its own agent loop, model contract, tools, sessions and workflow engine. Agent hierarchies, prompts, models, tools, and delegation rules are declared in YAML files called **Syndicates**; the engine in `lib/` runs whatever you put in `config/agents/`.

Gemini, Claude, GPT, Grok, Kimi, and DeepSeek each run on the engine's own adapter for their provider's API, TypeSafe's Jev answers a classifier's schema as calibrated decisions, and open-weight models run locally through Ollama with no API key. One Vercel AI Gateway or OpenRouter key serves every cloud model you have no direct key for. A subagent can also pick up tools at runtime from a Model Context Protocol (MCP) server.

## Ask your coding agent

Not sure what to build? Paste this into Codex, Claude Code, or any coding agent that has your project open:

```text
Read https://melch.ai/ask.md and look at my current project. Which one job here would most benefit from an agent built with Melch? Say whether one agent is enough, and what a second would add. If you can’t see a project, ask about my work first.
```

The agent reads a short page about what Melch is for, looks at your project, and names the job there that an agent would help with most. It works with nothing installed. [melch.ai](https://melch.ai/#ask) has Ask Codex and Ask Claude buttons that open the desktop app with this prompt filled in.

## Install in your coding agent

One command per agent installs the agent skills and the `melchizedek` MCP server. They need melchizedek-agents 1.19.0 or newer.

| Agent | Command |
|---|---|
| Claude Code | `claude plugin install melchizedek --marketplace jhwadman/melch-ai` |
| Antigravity | `agy plugin install https://github.com/jhwadman/melch-ai` |
| Codex, OpenCode | `npx melchizedek-agents connect`, in your project folder |

`npx melchizedek-agents connect` also writes the entry for Claude Code and Antigravity, and for Cursor and Gemini CLI with `--for cursor,gemini`. Then `npx melchizedek-agents init` scaffolds an agent on the provider whose key you have; [AGENT_SETUP.md](./AGENT_SETUP.md) is the whole path as a prompt for your coding agent.

> Companion repository for the curriculum at [lyceumagents.com/curriculum](https://lyceumagents.com/curriculum/). The framework works standalone or alongside the course.

---

## Features

- **Declarative YAML configuration** — Orchestrators, subagents, routing, output schemas, and tool assignments in one readable document. Tools and guards are registered in code; YAML names them.
- **Multi-model routing** — Mix providers within the same agent graph (`gemini-*`, `claude-*`, `gpt-*`, `grok-*`, `kimi-*`, `deepseek-*`, `jev-*`, and local `ollama/*`). Switching an agent's model is a one-line change, and one gateway key (`MODEL_GATEWAY`) stands in for every direct key you have not set.
- **Decision files** — Typed questions a decision model answers with probabilities, in their own YAML (`decisions/<name>.yaml`), run from code (`melchizedek-agents/decisions`), a workflow node or a script.
- **MCP integration** — Give an agent an `mcp_server_url:`, or several servers under `mcp_servers:`, and their tools are discovered over Streamable HTTP (or legacy SSE) and wrapped as agent tools at runtime. URLs are SSRF-guarded; an OAuth server with no pre-issued client is discovered and registered at, within the operator's host allowlist. In the other direction, `melchizedek-mcp` serves your syndicates as MCP tools to Claude Code, Codex and other MCP clients.
- **Persistent sessions & long-term memory** — Optional Supabase backend for session persistence and pgvector memory: transcripts are distilled into structured records and recalled by similarity in later sessions. Without it, sessions run in memory.
- **Native tools** — Web search, image generation, and a blind image-inventory tool that accepts only a file path, so the expected result can never reach the observer.
- **Agent-to-Agent (A2A) serving** — Serve any syndicate over HTTP as a JSON-RPC endpoint with bearer auth and rate limiting.
- **Knowledge bundle** — `wiki/` documents the framework as an [Open Knowledge Format](https://github.com/GoogleCloudPlatform/knowledge-catalog) bundle; `lib/wiki/` builds, lints, and searches any such bundle (`npm run mcp:wiki` serves the tools to MCP clients).
- **Coding agent skills** — Thirteen skills in the open `SKILL.md` standard for Claude Code, Codex, Antigravity, Cursor, OpenCode, and Gemini CLI, five of them for onboarding a user from whatever credentials they have.

---

## Quick Start

Start with `npx melchizedek-agents setup` (in a clone, `npm run setup`). Tell it what you have (no key, one or several provider keys, a gateway key, Vertex AI / Bedrock / Azure access, a server to put in front of other people, a ChatGPT plan to use on your own machine, or a Claude or Gemini sign-in) and it prints the startup guide for that level: which variables to set, the doctor check, which shipped syndicates run, and the first command. `npx melchizedek-agents setup --auto` detects the level from your environment without printing any value. The guides are also in [ONBOARDING.md](./ONBOARDING.md).

### 1. Local-only (no API keys)

Prerequisite: install [Ollama](https://ollama.com).

```bash
npm install
ollama pull qwen3:8b

# An assistant that converses, summarizes, keeps a task list, and queues jobs
npm run syndicate:assistant

# (Optional, in a second terminal) Run background jobs queued by the assistant
npm run assistant:worker

# A single local teaching agent
npm run syndicate:tutor

# A three-agent advocate/skeptic council, still local
npm run syndicate:council
```

`config/agents/examples/assistant.yaml` is the file to copy when you start your own agent.

### 2. Cloud models

The quickest way to every cloud model is one gateway key: set `MODEL_GATEWAY=vercel` (or `openrouter`) and `MODEL_GATEWAY_API_KEY` in `.env`, and every shipped syndicate runs, billed to that one account (web search runs as the gateway's own search, and xAI's x_search is the one tool a gateway cannot run; a direct key set beside it wins for its provider by default, and `MODEL_GATEWAY_PREFER=gateway` turns that round, with `MODEL_GATEWAY_EXCEPT` for the providers that take the opposite). Or bring the providers' own keys:

```bash
cp .env.example .env    # add GOOGLE_GENAI_API_KEY (free from Google AI Studio)
npm run chat:syndicate  # interactive REPL with the default syndicate (Gemini)
npm run doctor          # shows which syndicates your current keys unlock
```

Other providers are optional: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `MOONSHOT_API_KEY`, `DEEPSEEK_API_KEY` and `TYPESAFE_API_KEY` unlock the syndicates that use them (for example `npm run syndicate:claude`, or `npm run syndicate:classifier` for the Jev decision model).

Test the providers you have keys for:

```bash
npm run demo:models     # one prompt to every available provider, with token/latency traces
npm run demo:direct     # a single model call without syndicate orchestration
```

---

## Usage as a Library

Install into your existing project:

```bash
npm install melchizedek-agents
```

The package has no Google ADK dependency: 1.0.0 removed ADK, and every turn runs on the engine's own agent loop. Upgrading from 0.x: read the 1.0.0 "Breaking — read before upgrading" section of [`CHANGELOG.md`](./CHANGELOG.md).

Define your agents in `./config/agents/mine.yaml`, then run turns programmatically:

```typescript
import { InProcessSessionService, loadSyndicate, logProviderStatuses, runSyndicateTurn } from 'melchizedek-agents';

// 1. Report which providers have a key set
logProviderStatuses(console.log);

// 2. Load and validate syndicate YAML from ./config/agents/
const config = loadSyndicate('mine.yaml');

// 3. Execute a turn
const result = await runSyndicateTurn({
  config,
  parts: [{ text: 'What changed in the A2A 1.0 spec?' }],
  appName: 'my-app',
  userId: 'user-42',
  sessionId: 'conversation-7', // same id, same conversation
  sessionService: new InProcessSessionService(),
  events: {
    onProgress: (line) => console.log('…', line)
  },
});

console.log(result.status, result.text);
```

`runSyndicateTurn` is the same runtime the server, CLI, and eval harness use. It runs every syndicate on the engine's own agent loop and, for a workflow, its own scheduler (the `native` runtime, the only one). `MELCHIZEDEK_RUNTIME=adk` is an error that names 1.0.0; `npx melchizedek-agents doctor` prints the runtime in use (ADR 0107). To read syndicates from somewhere else, pass `loadSyndicate(file, { agentsDir })` or set `MELCHIZEDEK_AGENTS_DIR`. To serve inside your own Express app, mount `(await createA2AApp({ defaultSyndicate: 'mine.yaml', serverSecret })).app`. `events.onEvent` and `events.onTextDelta` follow the answering agent; `events.onAgentEvent(event, branch)` follows every delegated subagent live, its thinking, text and tool calls, with `branch.path` and `branch.callId` saying where it runs (ADR 0135).

A served syndicate also takes end-user ratings at `POST /feedback` (`{ traceId | taskId, score: 'up' | 'down' | 1–5, comment?, userId? }`, into the ledger's `adk_labels`; `melchizedek-agents/a2a/feedback`, ADR 0140), and `budgets(config, { onBudgetState, hardStop })` from `melchizedek-agents/a2a/policy` mirrors each caller's spend and takes an outside stop. On Postgres, `melchizedek_task_queue` (migration 0018) is the job queue's read model and `postgresStorage().retryTask(owner, id)` its Retry.

A program that runs several turns (a pipeline, a batch job) records itself as a run: `traceRun({ name, id }, fn)` and `traceStep(name, fn)` open step spans the ledger keeps, and every turn started inside them is tied to its run and step (`adk_turns.run_id`, `run_step_span_id`; ADR 0159). A model call made outside an agent is traced with `traceModelCall({ provider, model }, fn)`, where `fn` returns `{ result, usage }`: it gets the same `llm.request` row and price an agent's call gets.

```typescript
import { runSyndicateTurn, traceModelCall, traceRun, traceStep } from 'melchizedek-agents';

await traceRun({ name: 'daily', id: '2026-11-15' }, async () => {
  await traceStep('collect', () => runSyndicateTurn({ config, parts, appName, userId, sessionId }));
  await traceStep('label', () =>
    traceModelCall({ provider: 'gemini', model: 'gemini-3.5-flash-lite' }, async () => {
      const response = await myProviderCall();
      return { result: response.text, usage: { inputTokens: response.inputTokens, outputTokens: response.outputTokens } };
    }),
  );
});
```

The example syndicates ship inside the package at `node_modules/melchizedek-agents/config/agents/examples/`; copy one out as a starting point.

### Custom Tools and Guards

Register custom tools or guards before loading your configuration:

```typescript
import { registerTool, registerGuard, defineTool } from 'melchizedek-agents';

registerTool('myCustomTool', defineTool({ /* ... */ }));
registerGuard(myGuardInstance);
```

An API's spec can be read before an agent is given it: `parseOpenApiSpec` from `melchizedek-agents/openapi` lists its operations as the tools they become, each marked `readOnly` for a GET, and `checkHost` from `melchizedek-agents/net` is the engine's SSRF check for a spec URL's host (ADR 0162).

An agent file moves onto another provider by tier: `MODEL_TIERS` and `tierOf` from `melchizedek-agents/modelTiers` name each provider's light, standard and strong ids, and `rebase(text, base)` from `melchizedek-agents/modelBase` rewrites a file's Gemini models to that provider's ids in place, keeping every other byte. `npx melchizedek-init --provider <auto|name>` does this to the template it copies; `--model <id>` sets every agent to one id.

### The Model Adapters Alone

`melchizedek-agents/model` is the engine's model layer on its own: one message format for every provider, an adapter per provider, `resolveAdapter` over the same model-id prefixes the YAML uses, and `FallbackAdapter`. The peers (redis, the cloud SDKs) are optional.

```typescript
import { ClaudeAdapter, OllamaAdapter, resolveAdapter } from 'melchizedek-agents/model';
import type { ModelAdapter, ModelRequest } from 'melchizedek-agents/model';

async function ask(adapter: ModelAdapter, text: string): Promise<string> {
  const request: ModelRequest = {
    model: adapter.model,
    system: 'Answer in one sentence.',
    messages: [{ role: 'user', parts: [{ type: 'text', text }] }],
  };
  for await (const response of adapter.generate(request)) {
    if (response.partial) continue; // deltas while the model writes
    if (response.error) throw new Error(response.error.message);
    return response.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
  }
  return '';
}

// Claude: the key comes from ANTHROPIC_API_KEY in the environment.
console.log(await ask(new ClaudeAdapter({ model: 'claude-sonnet-4-6' }), 'What is A2A?'));

// Ollama: a local model, no key (OLLAMA_BASE_URL, else http://localhost:11434/v1).
console.log(await ask(new OllamaAdapter({ model: 'ollama/qwen3:8b' }), 'What is A2A?'));

// Or by id, with the same routing as a syndicate's `model:` field.
const adapter = resolveAdapter('ollama/qwen3:8b');
```

A Gemini id resolves to the engine's `GeminiAdapter` here, on `@google/genai`.

### CLI & Server Utilities

- `npx melchizedek-agents <subcommand>`: One entry for everything, with nothing installed. `connect` writes the agent skills, a `melchizedek` MCP server entry for Claude Code, Codex, Antigravity and OpenCode (`--for` adds Cursor or Gemini CLI) and the `AGENTS.md` block into this project; `validate [file|dir] [--json]` checks agent files without a key; the rest are listed below.
- `npx melchizedek-agents setup`: The onboarding menu: pick what you have, get the startup guide for it (`--auto` detects it).
- `npx melchizedek-agents init`: Copy a starter agent into `config/agents/` on the provider whose key is set (`--template <name>`, `--list`).
- `npx melchizedek-agents run <name>`: Interactive CLI REPL for any syndicate; with a message (`-- "…"`) it runs one turn, and `--json` prints the result as one JSON object.
- `npx melchizedek-agents serve`: Serve your `./config/agents/` over HTTP via JSON-RPC.
- `npx melchizedek-agents mcp`: Serve your syndicates as MCP tools, over stdio (Claude Code, Codex) or Streamable HTTP.
- `npx melchizedek-agents doctor`: Report which syndicates your keys unlock, without sending a request.
- `npx melchizedek-agents skills install`: Install the agent skills into `.claude/skills/` and `.agents/skills/` (`--agents-md` also points `AGENTS.md` at them).
- `npx melchizedek-agents db`, `registry`: Install and check the database schema; publish and roll back agent versions.

After `npm install melchizedek-agents`, every `melchizedek-<name>` bin also exists in that project (`npx melchizedek-chat`, `npx melchizedek-serve`, `npx melchizedek-mcp`, `npx melchizedek-doctor`, `npx melchizedek-skills`, `npx melchizedek-worker` and the rest). Without that install, use the `npx melchizedek-agents` forms: the bare names are not packages of their own.

### Use melch from Claude Code or Codex

`melchizedek-mcp` makes each syndicate an MCP tool (`{ message, session_id? }` in, the answer and its `session_id` out), plus `melch_resume` for a turn that pauses for an approval, a question or an authorization. Over stdio it also serves `melch_validate` and `melch_describe`, which check and describe the agent files as you write them. Run it from your project, where `.env` and `config/agents/` live:

```bash
claude mcp add melch -- npx -y -p melchizedek-agents melchizedek-mcp --syndicate research_desk
```

```toml
# ~/.codex/config.toml
[mcp_servers.melch]
command = "npx"
args = ["-y", "-p", "melchizedek-agents", "melchizedek-mcp", "--syndicate", "research_desk"]
cwd = "/path/to/your/project"
tool_timeout_sec = 900
```

`--http` serves Streamable HTTP on `127.0.0.1:4100/mcp`; beyond loopback it requires `MCP_SERVER_SECRET`. See [DOCUMENTATION.md § MCP server mode](./DOCUMENTATION.md#mcp-server-mode-melchizedek-mcp).

---

## Example Syndicates

Configurations live in `config/agents/examples/` and each demonstrates a different orchestration pattern:

| Syndicate | Pattern | Course Module |
|---|---|---|
| `assistant.yaml` | Conversational orchestrator with a persistent task list and a background job queue (local) | — |
| `harness.yaml` | Works from installed Agent Skills the way a coding harness does: an index in the prompt, a skill read on demand, `/name` to force one | — |
| `weather.yaml` | An HTTP API as tools from its OpenAPI spec (`openapi:`), no tool code, on Open-Meteo's keyless APIs | — |
| `pipeline.yaml` | A syndicate as a graph (`workflow:`): route on a field, fan out, join, retry, ask the person, publish | — |
| `support_desk.yaml` | A decision routes the message (`decision:` in a `workflow:`), a specialist answers it, and an unsure answer asks the person | — |
| `tutor.yaml` | Single local agent (Ollama); the anatomy of an instruction block | [1.03 · Agent Design](https://lyceumagents.com/curriculum/agent-design/) |
| `council.yaml` | Advocate/skeptic council weighed by an orchestrator (local) | [1.05 · Workflows & Voice](https://lyceumagents.com/curriculum/workflows-and-voice/) |
| `critic.yaml` | Drafter → Critic loop that re-drafts until a parsed confidence score clears the bar | [1.04 · Testing & Refinement](https://lyceumagents.com/curriculum/testing-and-refinement/) |
| `structured_critic.yaml` | The critic as one agent: it delegates to a Drafter, then answers in its own JSON schema (Claude) | — |
| `classifier.yaml` | A support-triage classifier on TypeSafe's Jev: the output schema is the questions, the answer is typed decisions with calibrated probabilities | — |
| `decisions/support_triage.yaml` | The same triage as a decision file: typed questions with confidence thresholds, on Gemini Decision or Jev | — |
| `delegation.yaml` | Intent routing to specialists via agent descriptions | [1.05 · Workflows & Voice](https://lyceumagents.com/curriculum/workflows-and-voice/) |
| `hierarchical.yaml` | Goal decomposition into sequential research and writing stages, then a checked merge | [1.05 · Workflows & Voice](https://lyceumagents.com/curriculum/workflows-and-voice/) |
| `style_council.yaml` | Three stylists with identical knowledge and different voices, behind one router | [1.05 · Workflows & Voice](https://lyceumagents.com/curriculum/workflows-and-voice/) |
| `syndicate.yaml` | Orchestrator paired with a grounded research subagent | [2.01 · The Protocol](https://lyceumagents.com/curriculum/melchizedek-protocol/) |
| `ares.yaml` | Long-term memory pipeline: preload, explicit recall, write at session end | [2.02 · Memory Systems](https://lyceumagents.com/curriculum/memory-systems/) |
| `patient_advocate.yaml` | Memory across sessions: diagnoses, medications, lab trends | [2.02 · Memory Systems](https://lyceumagents.com/curriculum/memory-systems/) |
| `librarian.yaml` | Tools discovered at runtime from an MCP server, including writes | [2.03 · MCP](https://lyceumagents.com/curriculum/mcp-extending-reach/) |
| `connectors.yaml` | One agent reaching two MCP servers at once (`mcp_servers:`) | — |
| `image_production.yaml` | Spec-first image generation, a blind inventory, and a separate spec auditor | [2.04 · Multimodal Agents](https://lyceumagents.com/curriculum/multimodal-agents/) |
| `current_events.yaml` | Current-event aggregation and fact-checking: an X researcher and a web researcher report to a tool-free arbiter | [2.05 · Fact-Checking Arbiter](https://lyceumagents.com/curriculum/fact-checking-agent/) |
| `claude.yaml` | Minimal configuration using the Anthropic adapter | — |
| `model_zoo.yaml` | One agent per chat provider (Qwen, Claude, Grok, GPT, Gemini, Kimi, DeepSeek); Jev, a decision model, has `classifier.yaml` | — |
| `research.yaml` | Plan-and-dispatch over keyless clinical and literature sources, with an identifier and retraction guard | — |
| `scriptorium.yaml` | Agents over the `wiki/` bundle: answer with citations, author through a validated save gate | — |
| `cartographers.yaml` | Agents that record the judgments in the wiki's prose as graph relations | — |
| `scribe.yaml` | A brief in, a finished document out: draft, audit against the brief, revise | — |
| `event_assistant.yaml` | The capstone's agent (local): answers from supplied event information and one read-only MCP tool, served over A2A to the starter app in `examples/capstone/` | [Put a syndicate behind your own website](https://lyceumagents.com/projects/syndicate-behind-your-website/) |

See `config/agents/syndicateSchema.yaml` for the annotated schema reference.

---

## Documentation

- [`QUICKSTART.md`](./QUICKSTART.md) — Detailed setup, including the optional Supabase/pgvector database.
- [`DOCUMENTATION.md`](./DOCUMENTATION.md) — Full reference: architecture, syndicate YAML, tools, memory, providers, A2A, extending, security.
- [`AGENT_SETUP.md`](./AGENT_SETUP.md) — A paste-ready prompt that walks your coding agent (Claude Code, Codex, Antigravity, Cursor, OpenCode, Gemini CLI) through setup.
- [`skills/README.md`](./skills/README.md) — The bundled `SKILL.md` suite.
- [`VERSIONING.md`](./VERSIONING.md) — What an upgrade may break, deprecation, and which versions get fixes.
- [`SUPPORT.md`](./SUPPORT.md) — Where to ask, and what to expect: a single-maintainer project with no SLA.
- [`SECURITY.md`](./SECURITY.md), [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).

## License

MIT — see [`LICENSE`](./LICENSE).
