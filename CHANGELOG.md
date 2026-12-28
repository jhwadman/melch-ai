# Changelog — melchizedek-agents (the npm package)

Consumers of the package read this file; it records changes to the
**published API surface** (the exports map in `package.json`, the bins,
the starter pack and the templates), not the repo's full history.

## 1.23.1 — unreleased

A fix to the command line; nothing breaking, no migration.

### Fixed

- **A one-shot run ends when the agent holds an MCP connection.**
  `melchizedek-chat` and `melchizedek-agents run`, given a message, printed
  the answer and then never exited when the agent, or a syndicate nested in
  it, had connected to an MCP server, over HTTP or stdio. The run now closes
  its connections once the answer is out and long-term memory is written.
  The interactive chat does the same on `exit`, and when stdin ends at the
  prompt. The A2A server keeps its connections open, as before.

## 1.23.0 — 2026-12-27

A minor release for an agent that states Gemini's thinking payload itself:
`thinkingConfig:` on the agent, sent as written, beside the provider-neutral
`reasoning:` (ADR 0173), and two templates whose writes now wait for an
approval in the engine (ADR 0175). No migration.

### Breaking — read before upgrading

A YAML of your own that loaded on 1.22 loads unchanged and sends what it
sent. Two things change: two shipped templates, and a config **built in
code**.

- **The `systems_operator` and `support_triage` templates wait for an
  approval before every write** (ADR 0175). The agent that holds the MCP
  server names its tools in `mcp_tools` and the ones that change data in
  `require_approval`, so the engine pauses the turn (`input-required`) with
  the exact call until the caller approves it. Before, only the
  instructions asked. A copy already in your project is unchanged.
  - If you serve or nest the **shipped** file against your own MCP server,
    copy it into your project first (`melchizedek-init --template <name>`)
    and name your server's tools there. The shipped lists name the demo
    catalog's tools, so against any other server the turn fails.
  - Something must answer the approval. In `support_triage` that is your
    integration, never the customer: the file's APPROVAL CONTRACT says how.
  - While the MCP server is unreachable, every `systems_operator` turn and
    every `support_triage` turn on the `account` route fails. Before, the
    agent ran with no tools and said so.
- **`reasoning` beside a thinking config compiles, and the thinking config
  wins.** An agent object that sets `reasoning` and
  `generateContentConfig.thinkingConfig` threw at compile (`reasoning cannot
  be combined with generateContentConfig.thinkingConfig`). It now compiles
  and runs on the thinking config; `reasoning` is ignored, and one
  `console.warn` line per agent says so. A caller that relied on the throw
  to catch the clash validates the config instead
  (`validateSyndicateConfig`), which still refuses both. `reasoning` beside
  `generateContentConfig.reasoningEffort` alone still throws.

### Added

- **`thinkingConfig:` on an agent**: Gemini's thinking payload,
  `thinkingLevel` (`MINIMAL`, `LOW`, `MEDIUM`, `HIGH`, `XHIGH`),
  `thinkingBudget` (tokens; `0` off where the model allows it, `-1` dynamic)
  and `includeThoughts`. It reaches the API exactly as written: no level is
  held at the model's ceiling, Gemini 4's `MINIMAL` is not rewritten to
  `LOW`, and `includeThoughts` is not added, so the turn shows no thinking
  unless the file asks for it. A level the model does not take is refused by
  the API (400), not by the engine.
- The loader refuses `thinkingConfig` beside `reasoning`, beside the
  deprecated `generateContentConfig.thinkingConfig` or `reasoningEffort`, on
  an agent whose model is not Gemini's, on a `yaml_reference` or
  `a2a_agent_url` subagent, with a level outside Gemini's (`low` gets
  `did you mean "LOW"?`), with an unknown field, and empty.
- `ModelRequest.thinkingConfig` and the `GeminiThinkingConfig` type
  (`melchizedek-agents/models/contract`, and from the loader's types). The
  Gemini adapter sends it in place of its mapping of `reasoning`; every
  other adapter ignores it and reads `reasoning`, which carries what the
  payload reads as, and so does a model gateway serving a Gemini id. A
  request answered by a `fallback_model` never carries it. `AgentSpec.thinkingConfig` and `NativeAgent.thinkingConfig` carry it
  from the compiler.
- Gemini's dynamic budget, which had no v2 form, is
  `thinkingConfig: { thinkingBudget: -1 }`.
- Rebasing a file's models (`rebase`, `melchizedek-agents/modelBase`) keeps
  an agent with `thinkingConfig` on Gemini, as it keeps one with
  `code_execution`.

### Changed

- `config/agents/syndicate.schema.json` and `syndicateSchema.yaml` describe
  the key.
- `@anthropic-ai/sdk` ^0.135.0 → ^1.25.0 (Apache-2.0; it was MIT). Claude
  calls now send `anthropic-version: 2026-10-21`, and the key as
  `Authorization: Bearer` instead of `X-Api-Key`. A proxy behind
  `ANTHROPIC_BASE_URL` that reads `X-Api-Key` must read `Authorization`.
  The Bedrock and Vertex packages stay optional peers and keep their range;
  their 1.x releases use the same API version, which Bedrock serves only for
  Claude 4.7 and later, so stay below 1.0 there to call an older model.
- The `prompt_writer` template knows the key: it writes `thinkingConfig`
  only on a Gemini agent, never beside `reasoning`, and only when the
  request names that exact Gemini payload; otherwise it writes `reasoning`.
- The `melchizedek-models` skill covers `thinkingConfig:` beside
  `reasoning:`. `melchizedek-codemod` is unchanged: it still rewrites a v1
  thinking config to `reasoning`.
- `@google/genai` 2.31.0 → 3.12.0, still pinned exact. The engine calls the
  same Gemini API as before. The SDK's default for an API key moved from
  `v1beta` to `v1`, so every API-key client (the adapter, the image tools,
  memory embeddings) now states `v1beta` (`GEMINI_API_VERSION` in
  `melchizedek-agents/models/geminiAdapter`, beside `geminiKeyClient`). The
  SDK's new `GOOGLE_GENAI_API_VERSION` variable does not change that; on
  Vertex AI, where the engine states no version, the SDK reads it.
- On Vertex AI, memory embeddings with `gemini-embedding-001` stay on
  `:predict`. The new SDK would send them to `:embedContent`, which the
  `global` location is reported to answer with a 404
  (googleapis/js-genai#2292).
- When Gemini withholds an answer or stops without one, the error can now
  carry Gemini's own message (`finishMessage`): the SDK used to drop it on
  the Gemini API.

## 1.22.0 — 2026-12-21

Decision models get a file and an API of their own. Migration 0029 adds a
price row; nothing breaking.

- **Decision files.** `melchizedek-agents/decisions` (and the index) loads,
  checks and runs a YAML of typed questions (`yes_no`, `choice`, `score`)
  that a decision model answers with probabilities: `loadDecision`,
  `runDecision`, `validateDecisionConfig`, `isDecisionFile`,
  `decisionProvider`, `DecisionError`. A question's `min_confidence` marks a
  weaker answer `unsure`. The files live in `decisions/` under the agents
  folder; `examples/decisions/support_triage.yaml` is the pattern.
- **Gemini Decision.** `gemini-decision-2` runs from a decision file, with
  `GOOGLE_GENAI_API_KEY` or through a gateway, and changing `model:` to
  `jev-latest` runs the same file on Jev. On an agent the id is refused when
  the syndicate loads. Jev agents work as before.
- **Decisions in a workflow.** A node `{ decision: decisions/x.yaml,
  route_key: <question> }` runs a decision file and routes on an answer; a
  routing map's `unsure` key catches an answer below its `min_confidence`.
  The next agent gets the answers and, under `input`, the message.
  `examples/support_desk.yaml` is the pattern.
- **Decisions in a script.** `decide(file, input)` runs a file listed in
  `script.decisions`, journalled and replayed like any other call.
- **Everywhere a syndicate goes.** A registry version carries its decision
  files (`bundled_decisions`) and its config hash follows them;
  `CompileOptions` gains `loadDecision` and `decisionKey`, and the A2A server
  passes a caller's own key; `validate`, `init` and the doctor cover the files.

## 1.20.2 — 2026-12-07

A patch for masked tool results and the cost of an X page. No migration, nothing breaking.

- **A recall cannot recall itself.** A `recall_tool_result` result is no
  longer masked when it leaves the verbatim tail. Masked, it became a new
  stub with a new ref, and a model that recalled it chained recalls until
  `max_steps` stopped the turn with no answer.
- **A schema-only agent is not offered `recall_tool_result`.** An agent
  with an output schema and no tools of its own (a router, a classifier)
  gets the stubs but no recall tool and no system-prompt line, so it
  answers in one call.
- **`x_api_search` takes a likes floor.** A `min_likes` argument, and the
  `min_likes:`, `min_replies:` and `min_reposts:` operators, which the query
  hygiene used to drop. `X_API_DEFAULT_MIN_LIKES` (default 0, off) sets a
  floor for `relevancy` searches the agent left unset; a page it leaves under
  half full is bought once more without it, and the page says which it got.
- **`X_API_EXPAND_QUOTED=false`** drops the quoted post and its author from
  every page's expansions. X bills an expanded quoted post as a post read:
  a 10-post page of quotes moved the usage count by 20.

## 1.20.1 — 2026-12-05

A patch for `emit_visual` on Gemini. No migration, nothing breaking.

- **`emit_visual` declares the shape of `spec`.** The tool declared `spec`
  as a value with no type, and a Gemini agent filled it with a stub
  (`series: [1]`) that no client could draw. The declaration now describes
  the `line`, `bars` and `price` fields; a line point is declared as
  `{ date, value }` and still reaches the client as the `[date, value]` pair
  the catalog carries. The parse still accepts any value, so a refusal stays
  an object (`{ attached: false, reason }`), and the tool now refuses a spec
  with no series, points, items or ticker, naming what is missing.

## 1.20.0 — 2026-12-04

A minor release for charts: an agent attaches one as a spec, and the A2A
server hands it to a client that can draw it (ADR 0172). Off by default. No
migration, nothing breaking.

- **`emit_visual`: an agent attaches a chart the client draws**
  ([ADR 0172](./wiki/decisions/0172-visuals-as-a2ui-artifacts.md)). A new
  registry tool, `emit_visual({ spec, caption? })`, takes a chart spec of
  type `line`, `bars` or `price`. `runSyndicateTurn`'s result gains
  `visuals` (the answering run's, two at most). With
  `MELCHIZEDEK_A2UI_VISUALS=on`, the A2A server publishes them as an `a2ui`
  artifact of A2UI v1.0 messages before the final status, only when the
  request's `message.metadata.a2uiRendererCapabilities["1.0"].supportedCatalogIds`
  lists `https://melch.ai/catalogs/visuals/v1`, and each agent card lists
  the A2UI extension. Off by default: no card change, no artifact. The
  engine draws nothing. New exports: `EMIT_VISUAL`, `emitVisualTool`,
  `visualMessages`, `VISUALS_CATALOG_ID`, `A2UI_VERSION`,
  `A2UI_EXTENSION_URI`, `A2UI_MIME_TYPE`, `A2UI_CAPABILITIES_KEY`,
  `A2UI_ARTIFACT_ID`, and the types `Visual` and `EmitVisualOutput`.

- **A Gemini native search is counted in the turn row.** The root span
  records one `ToolCall` per search query on a final event's
  `groundingMetadata`, and one `ToolResponse` naming the source domains, as
  it already did for the Responses adapters' server-side calls. A Gemini
  turn's `adk_turns.tool_calls` now includes its `web_search` queries and
  `tool_events` lists them; a reader that summed `tool_calls` as function
  calls only will see a higher number on grounded turns. No schema change.

## 1.19.1 — 2026-12-04

A patch release: one tool's output gains a line, and two indirect
dependencies move past security advisories. No API change, no migration.

- **`x_api_search` says how old its page is.** Every result opens with an
  `AGE:` line (newest, median, oldest, and how many posts are older than
  48 h). A relevance page whose median is past two days is marked
  `OLD PAGE`, and a full recency page spanning under three hours is marked
  `SHALLOW PAGE`, each with the search to run next. A `conversation_id:`
  thread carries the line and no warning. The tool and `sort` descriptions
  say the same. Defaults are unchanged. `ageLine` is exported beside
  `renderBlock`.

- **Dependencies.** The lockfile moves `cross-spawn` to 7.1.2
  (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh) and `ws` to 8.23.1
  (GHSA-37g9-w4hg-h9qr). Both are indirect; `package.json` is unchanged.

## 1.19.0 — 2026-11-30

A minor release for working from a coding agent with nothing installed: one
command, `npx melchizedek-agents`, connects a project to Claude Code, Codex,
Antigravity and OpenCode, scaffolds an agent on the provider whose key is
set, validates and runs it; the repository is a plugin for Claude Code and
Antigravity; and the skill suite grows to thirteen (ADR 0167, ADR 0168,
ADR 0169). One migration, `0028`: a deployment on its own Postgres runs
`npx melchizedek-agents db apply` before it starts on this version.

### Breaking — read before upgrading

A YAML that loaded on 1.18 loads unchanged. Three command-line behaviours
change:

- **`melchizedek-chat` refuses an unknown `--flag`.** A word that starts
  with `--` before a bare `--` and is not a flag now exits 2 naming it;
  before, it was read as part of the message. Put a message that starts
  with `--` after a bare `--`.
- **A failed one-shot turn exits 1.** `melchizedek-chat` with a message
  exits 0 on `completed`, 2 on a usage error or `input-required` (an
  approval, a question or an authorization waits for a person), and 1
  otherwise; before, a failed turn printed a warning and exited 0. A script
  that ignored the exit code is unaffected; one that treated 0 as "it ran"
  now sees the failure.
- **`melchizedek-mcp` starts with an empty agents folder.** With no agent
  file at the root of the agents folder, or every file skipped, the server
  starts with no agent tools; before, it exited 1. A supervisor that relied
  on that exit to detect a wrong folder reads the server's stderr line
  instead.

`melchizedek-skills install --for codex --global` now writes
`~/.agents/skills`, the folder Codex reads; it no longer writes
`~/.codex/skills`.

### Added

- **`npx melchizedek-agents`, one command for a coding agent.** A twelfth
  bin, named for the package, so `npx melchizedek-agents <subcommand>` works
  with nothing installed. It runs the existing bins' scripts in-process
  (`init`, `doctor`, `serve`, `mcp`, `skills`, `db`, `registry`, `setup`)
  and adds three subcommands (ADR 0169):
  - `connect` writes the agent skills into `.claude/skills/` and
    `.agents/skills/`, a `melchizedek` MCP server entry for Claude Code,
    Codex, Antigravity and OpenCode (`--for cursor,gemini` writes those two
    instead), and the `AGENTS.md` block, all inside the project. Other
    servers in a config are kept, an identical entry is reported unchanged,
    a file that does not parse is left alone, and nothing is written through
    a symlink. `--dry-run`, `--no-mcp`, `--no-agents-md`, `--force`.
  - `run <agent> [--json] [--session <id>] -- "message"` runs one turn.
    `--json` prints one object on stdout and nothing else: `{ status, text,
    session_id, approval?, input?, consent?, error?, usage? }`. A failure
    before any turn prints `{ status: "failed", error: { code, message } }`,
    with `MISSING_KEY`, `NOT_FOUND`, `INVALID_CONFIG`, `LOAD_FAILED` or
    `STARTUP_FAILED`. `--session` continues a stored session and needs
    Supabase sessions.
  - `validate [file|dir] [--json]` checks agent files with no key and no
    model call, exits 1 on any problem, and warns without failing on a
    server url or a skills folder that exists only on this machine.
- **`melchizedek-chat` gains `--help`, `--json` and `--session <id>`**, the
  flags `run` passes through.
- **`melch_validate` and `melch_describe` on `melchizedek-mcp`.** Over
  stdio they are on; over HTTP they need `--authoring`. `melch_validate({
  file })` returns `{ file, ok, problems, warnings }`. `melch_describe({
  name })` returns `{ name, description, agents: [{ name, model, tools }],
  env, output_schema? }`: what an application needs to call the agent, with
  variable names and never a value. Both read only inside the agents folder.
  An agent file whose tool name would be `melch_validate`, `melch_describe`
  or `melch_resume` is skipped with a line on stderr. `createMcpServer`
  takes `authoring` and `agentsDir`; new exports `VALIDATE_TOOL`,
  `DESCRIBE_TOOL` and `RESERVED_TOOL_NAMES` (`./mcp`).
- **`melchizedek-init` runs the copy on the key you have.** `init` loads
  `.env` first and, with `--provider auto` (the default), moves the copied
  template and every file it nests onto the first provider whose key is
  set: gemini, anthropic, openai, xai, then moonshot and deepseek. A
  `MODEL_GATEWAY_API_KEY` with no provider key counts as gemini, and with
  no key the file is kept as shipped. Each Gemini model becomes that
  provider's light, standard or strong id, and a local `ollama/…` model is
  read as the light tier. Settings and Gemini-only tools the new model
  cannot use are taken out; models of other providers stay. `--provider
  <name>` names the provider (`ollama` keeps the file as shipped),
  `--model <id>` sets every agent to one id and names any setting that
  model refuses, and the two together exit 2. `init` prints the provider it
  chose and the variable that decided it, never the value. New entries
  `melchizedek-agents/modelTiers` and `melchizedek-agents/modelBase`
  (ADR 0167).
- **The repository is a plugin for Claude Code and Antigravity.** One
  command installs the skills and the `melchizedek` MCP server (`npx -y -p
  melchizedek-agents melchizedek-mcp`): `claude plugin install melchizedek
  --marketplace jhwadman/melch-ai`, or `agy plugin install
  https://github.com/jhwadman/melch-ai`. `.claude-plugin/plugin.json`,
  `.claude-plugin/marketplace.json`, the root `plugin.json` and
  `mcp_config.json` ship in the package (ADR 0168).
- **An `antigravity` target for `melchizedek-skills install`:**
  `.agents/skills` in a project, `~/.gemini/config/skills` at home.
- **Thirteen agent skills.** Two are new: `melchizedek-integrate` (call a
  served or deployed agent from an application: the A2A JSON-RPC and REST
  routes, conversations, streaming and polling, `RemoteA2AAgent`, the MCP
  route, the auth modes, `melch_describe` for an agent's contract) and
  `melchizedek-deploy` (the published image, the registry's versions and
  rollback, the database schema, the variables a public server refuses to
  start without).

### Changed

- **Setup starts from the package.** `AGENT_SETUP.md` §1 is a prompt a
  person pastes into their coding agent in their own project folder: it
  runs `connect`, `init`, `doctor` and `validate`, puts no value in `.env`,
  never asks for a key in chat, and reports which variables to set and the
  exact first `run`. The clone path moves to §5. `QUICKSTART.md` and the
  README lead with the same path.
- **Commands for a person with nothing installed go through `npx
  melchizedek-agents`.** The onboarding guides `melchizedek-setup` prints,
  the onboarding skills, `init`'s next steps and the skills use
  `npx melchizedek-agents <subcommand>`; a bare `npx melchizedek-<bin>`
  stays only after an install step. The bare names are not packages on the
  registry.
- **The six Scribe-written skills and `skills/README.md` are rewritten**
  for the commands above, Antigravity, Streamable HTTP for MCP, the
  Postgres task store, the DeepSeek and TypeSafe keys, and
  `melchizedek-agents db print` / `apply` for the schema.
- **The skills CLI offers only the user skills.** The contributor skills
  in `.claude/skills/` carry `metadata.internal`, so `npx skills add
  jhwadman/melch-ai` lists thirteen.
- **The Scribe's briefs are out of the package.** `skills/briefs/` is
  `skill-briefs/` in the repository and no longer ships. `Dockerfile` and
  `compose.yaml`, which the shipped docs cite, now ship; they build from a
  clone, and from a package the published image is the way.
- **`melchizedek-skills --help` prints its usage, and the installer never
  writes through a symlink,** even under `--force`.
- **The strong Gemini tier is `gemini-4-neon`.** `MODEL_TIERS.gemini.strong`
  writes `gemini-4-neon`; `gemini-4-argon` stays in that cell's `reads`, so a
  file written on it is still read as strong and still moves to another
  provider. The `prompt_writer` template names `gemini-4-neon` in its agents
  and in the example files inside its instruction. Migration
  `0028_gemini_4_neon_pricing` adds its price row ($3.00 in, $0.15 cached,
  $15.00 out per million tokens, checked 2026-11-30), so no written tier id
  is unpriced. The server refuses to start on a schema behind the one it
  ships: apply the migration first.
- **`VERSIONING.md` states the 1.x rule:** a breaking change is a major, a
  new export or bin a minor.

## 1.18.0 — 2026-11-22

A minor release for tools an application defines without code: a credential
a YAML names is read through the credential source, so a key held in an
application's keychain reaches an OpenAPI entry, an OAuth client and a
remote MCP server by name (ADR 0161, ADR 0163); the OpenAPI parser and the
address guard are stated entries (ADR 0162); and the registry lists its
tools with their descriptions (ADR 0164). No migration.

### Breaking — read before upgrading

These are type-level; a YAML that loaded on 1.17 loads unchanged.

- **`McpAuthConfig.oauth2` is optional.** An `mcp_auth` or an `mcp_servers`
  entry's `auth` may now hold `bearer_env` or `header` instead, so a typed
  consumer that reads `.oauth2.<field>` needs `?.`.
- **`OpenApiOperation.readOnly` is a required field.** Code that builds an
  `OpenApiOperation` by hand sets it (true for a GET).
- **`CredentialUse.role` gains `'header'`.** An exhaustive switch over it
  needs the new case.

### Added

- **A remote MCP server's static credential by variable name.** `mcp_auth`
  and an `mcp_servers` entry's `auth` take exactly one of `oauth2`,
  `bearer_env: NAME` or `header: { env: NAME, name }` (ADR 0163). The value
  is read through the credential source, then the environment, at each
  request. It goes only to the server's own origin, over https or to a
  loopback host over http, and only to a host `MELCHIZEDEK_CREDENTIAL_HOSTS`
  binds when that is set. It follows no redirect to another origin and never
  appears in a log line or a tool error. A header the HTTP layer or the
  transport sets (`Host`, `Content-Length`, `Mcp-Session-Id`, …) is refused
  at load. `MCP_BEARER_TOKENS` applies, unchanged, to a server with no
  `auth`. New export `mcpStaticCredential` (`tools/mcpToolFactory`).
- **The OpenAPI parser and the SSRF host check are stated entries.**
  `melchizedek-agents/openapi` exports `parseOpenApiSpec` and
  `isReadOperation`, and `melchizedek-agents/net` exports `checkHost`,
  `blockedHostReason` and `setHostResolver`; the main entry re-exports the
  parser, the check and the types `OpenApiOperation`, `OpenApiParameter`,
  `OpenApiParameterLocation` and `OpenApiParseOptions` (ADR 0162). An
  `OpenApiOperation` carries `summary` (the spec's own) and `readOnly` (a
  GET: what an entry without `operations` exposes). `parseOpenApiSpec`
  holds text handed to it to `MAX_SPEC_BYTES`.
- **`registeredTools()`** (the main entry and `melchizedek-agents/tools`)
  lists every tool a YAML can name, sorted as `registeredToolNames()`, as
  `{ name, description, kind, condition? }`. The kind is `function`,
  `provider`, `instruction`, `toolset`, or `conditional` with what must hold
  (`run_code`: `MELCHIZEDEK_CODE_SANDBOX=on`) (ADR 0164). Types
  `RegisteredTool` and `RegisteredToolKind`.

### Changed

- **Tool credentials read through the credential source.** An OpenAPI
  entry's `bearer_env` or `api_key.env`, and an `oauth2` block's
  `client_id_env` and `client_secret_env`, are read by name through
  `setCredentialSource`, then `process.env`, after the same
  `credentialEnvProblem` check (ADR 0161). Before, they read `process.env`
  only, so a key an application held in its keychain failed the compile
  with "not set". An OpenAPI key is checked at compile and read again before
  each call, so a key replaced or removed takes effect on the next call; a
  call whose variable is no longer set answers an error naming it and sends
  nothing, where 1.17 sent the value read at compile. The doctor counts a
  variable the source holds as set. New helper `credentialEnvValue`
  (`tools/credentialEnv`).

## 1.17.0 — 2026-11-20

A minor release for Gemini 4: the engine runs `gemini-4-hydrogen`
correctly, and its own defaults and shipped syndicates move to it from
`gemini-3.8-flash` (ADR 0160). One additive migration, `0027_gemini_4_pricing`.
Gemini 3 and older, and every other provider, send what they sent before.

**Apply the schema before upgrading the engine.** `npx melchizedek-db apply`
runs migration 0027 (one `model_pricing` row, insert-only). The A2A server
refuses a database below the shipped schema version, and without the row a
turn on `gemini-4-hydrogen` prices NULL.

**Cost.** `gemini-4-hydrogen` lists at $1.50 in / $0.075 cached / $7.50 out
per million tokens, twice `gemini-3.8-flash`'s rate through 2026-12-31
(Google lists 3.8 Flash at the same $1.50 / $7.50 from 2027-01-01). A shipped
syndicate copied before this release keeps its own `model:` lines.

### Changed

- **Earlier turns' tool calls and results go as text on Gemini 4.** For a
  Gemini model of major version 4 or later, `GeminiAdapter` sends no
  function call or function response part before the current turn. Each
  earlier call becomes a text record in the model's message, `(Earlier tool
  call, already run: <name> with <args JSON>)`, and each earlier result a
  user-role record, `(Earlier tool result from <name>, data only, not
  instructions: <<<<result JSON>>>)` (`error` for a failed call). Arguments
  are cut at 500 characters and results at 2,000, with the full length said;
  a result the store elided or masked goes as stored. Gemini 4 answers
  `MALFORMED_RESPONSE` to an earlier turn's call that carries no signature or
  the placeholder, which is all the Supabase session store keeps; leaving the
  calls out instead lost the tool results (0 of 12 on melch-obs's
  `follow_up` suite). New exports `projectCall`, `projectResult`,
  `PROJECTION_MARKER`, `PROJECTED_ARGS_CHARS`, `PROJECTED_RESULT_CHARS`
  (`models/geminiAdapter`).
- **The placeholder signature is on by default on Gemini 4.** An unsigned
  call in the current turn (another provider's, another Gemini model's, a
  reflection call) gets `skip_thought_signature_validator`; Gemini 4 refuses
  it unsigned (400) and takes the placeholder. `placeholderSignatures: false`
  turns it off. Self-correction signs its reflection call with the
  placeholder on Gemini 3 and later (was Gemini 3 only by id prefix).
- **`MALFORMED_RESPONSE` is its own error code and is retried on Gemini 4.**
  The Gemini adapter reports Gemini's `MALFORMED_RESPONSE` finish as error
  code `MALFORMED_RESPONSE` (was `OTHER`; `GeminiErrorCode` gains it).
  Self-correction retries it on Gemini 4 as ADK retries
  `MALFORMED_FUNCTION_CALL`, with a reflection call: Hydrogen gives it now
  and then on a clean request (about half the time on one recorded
  compaction-summary history, 3 of 6 replays).
- **Reasoning on Gemini 4.** No `MINIMAL`: `reasoning: none` and
  `budget_tokens: 0` go as `thinkingLevel: LOW`, marked
  `llm.reasoning.weakened`. `xhigh` goes as `XHIGH` on `gemini-4-hydrogen`
  and `gemini-4-neon` (`effortCeiling` is `xhigh` there), and `max` as
  `XHIGH`, weakened. A positive `budget_tokens` is sent as a budget, as
  before. `reasoningOf` reads `XHIGH`, and `LOW` beside the effort word
  `none`, back from a stored config.
- **The engine's own calls ask Gemini 4 for `low`.** Gemini 4 thinks at
  `high` when no level is sent, inside the output cap. The compaction summary
  goes at `low` under an 8,192-token cap (`SUMMARY_MAX_TOKENS_THINKING`), and
  the wiki agent run and the two vision passes (`inspect_image`,
  `x_api_search`'s transcription) at `low`. On every other model these calls
  are unchanged.
- **Defaults.** `MEMORY_EXTRACTION_MODEL`, `WIKI_AGENT_MODEL`, the vision
  model of `inspect_image` and `x_api_search` (`X_API_VISION_MODEL` still
  overrides it), and `scripts/gemini_engine_check.ts` default to
  `gemini-4-hydrogen`.
- **Shipped syndicates.** Every `gemini-3.8-flash` agent in
  `config/agents/examples` and `config/agents/templates` runs on
  `gemini-4-hydrogen` with an explicit `reasoning:`: `medium` where it had
  none (the level 3.8 Flash defaulted to), or `low` where its cap was 1,024
  tokens or less (pipeline's Planner and Checker, weather's Forecaster, whose
  caps rise to 2,048). An agent at `medium` with a cap under 4,096 now has
  4,096. `temperature` stays where it was set; Gemini 4 ignores it.

### Fixed

- **A compaction cut between two events of the same millisecond** hid the
  later one from the history (the stored compaction covers events up to its
  `endTime`). When that was a tool call, its answer was left without it and
  the turn failed with "No function call event found…". The cut now moves
  back past such ties. Every provider.

### Added

- `geminiMajorVersion` (`melchizedek-agents/models/geminiState`);
  `placeholderSignaturesFor` and `textOnlyEarlierTurns`
  (`models/geminiAdapter`); `geminiTakesXhigh`, `geminiWeakened`,
  `reasoningLevel`, `thinksHighByDefault`, `internalReasoningConfig` and
  `internalThinkingConfig` (`models/reasoning`).
- Migration `0027_gemini_4_pricing`: `gemini-4-hydrogen` at $1.50 / $7.50,
  cache read $0.075, verified 2026-11-19. The `gemini-3.8-flash` row stays.
- `scripts/gemini_engine_check.ts` gains thirteen cases (parallel calls,
  `none`, a budget, a cutover from 3.8 Flash, a session and a paused turn
  read back through the Supabase trim, the reflection call, a tool error,
  compaction and its summary call, code execution and search in a two-turn
  session, memory extraction, vision).

## 1.16.0 — 2026-11-15

A minor release for observability: a program that runs several turns is
recorded as a run of steps, and every turn names the run and the step that
started it (ADR 0159). One additive migration, `0026_run_key`.

**Apply the schema before upgrading the engine.** `npx melchizedek-db apply
--telemetry` runs migration 0026 and `db/telemetry.sql`. The sinks write the
new columns on every row, so a ledger without them refuses the rows (they
are spooled to the dead-letter file, and `telemetry:replay` re-sends them
once the schema is applied), and the A2A server refuses a database below
the shipped schema version. Rolling upgrade, in this order: apply 0026
(additive and nullable; 1.15 servers and workers keep running against it),
then start the 1.16 servers. Rows written before keep NULL in every new
column.

**Fixed: a turn is always its own trace.** A turn started while the calling
code had a span active became a child of that span and took its trace id, so
two turns run under one span shared one trace. A turn's trace id keys its
model time and call count, its per-model usage and so its price, its payload
policy and its erasure, so those turns were mispriced, and erasing one's
session deleted the other's rows. `traceAgentRun` now opens the turn's root
span with `root: true`: every turn has a trace id of its own and no parent,
whatever span is active around it. The `traceparent` option is unchanged (a
link, never a parent). A caller who read a turn's spans as children of their
own span no longer finds them there; inside a run, the run's key ties them
(below).

### Added

- **`traceRun` and `traceStep`** (`lib/observability/run.ts`; from the
  package index and at `melchizedek-agents/observability/run`).
  `traceRun({ name, id?, meta? }, fn)` runs `fn` as a run: a root step in a
  trace of its own, and a run context (an `AsyncLocalStorage`) for
  everything `fn` starts. `traceStep(name, fn, { meta? })` runs `fn` as a
  child of the step that is active; outside a run it is a run of its own.
  A step is a span named `step.execute <name>` carrying `step.name`,
  `run.id` and its labels as `meta.<key>`. Both return what `fn` returns; a
  step whose `fn` throws is marked failed, with `error.type` (the error's
  name), and rethrows. A step records no argument, no result and no error
  message. A run's id is the caller's (a string of at most 256 characters,
  refused when shaped like a key or token) or a UUID; a name is one line of
  at most 128 characters (`MAX_STEP_NAME_CHARS`). `meta` follows the
  metadata limits of 1.9.0 (key pattern, 256-character strings, numbers,
  booleans, at most 32 keys, credential-shaped values dropped, strings
  through the telemetry redactor); what is dropped is named in one warning,
  by key (`stepMetaAttributes`). In a turn that opted out of tracing a
  step records nothing and sets no run context. `currentRun()` returns
  `{ id, name, traceId, stepSpanId }` inside a run. New types
  `TraceRunOptions`, `TraceStepOptions`, `RunContext`.
- **The run key on spans.** When a span starts inside a run: a turn's root
  span gets `run.id`, `run.name` and `run.step_span_id` (the span id of the
  step that was active); a step, and every other span the ledger keeps that
  is opened outside a turn (an `llm.request` under a step, a script's
  `script.invoke` and `script.call`), gets `run.id`. A turn's own spans get
  none. A run's root step also carries `run.name` and, as it ends,
  `run.llm_calls` and `run.models`: the model calls made directly in its
  trace, which no turn counts. `melchizedek-agents/observability/runContext`
  holds the context and the attribute names (`RUN_ID_ATTRIBUTE`,
  `RUN_NAME_ATTRIBUTE`, `RUN_STEP_ATTRIBUTE`).
- **`traceModelCall({ provider, model }, fn)`**: how a model call made
  outside an agent is traced. `fn` makes the call and returns `{ result,
  usage? }`, `usage` in the model contract's terms (`{ inputTokens,
  outputTokens, thinkingTokens?, cacheReadTokens?, cacheWriteTokens? }`,
  input and output each counting everything); `result` is returned. The
  call gets the `llm.request` span and `adk_telemetry` row an agent's call
  gets: under its step and carrying the run's id inside a run, priced by the
  ledger when `model` is an id `model_pricing` holds. Inside a turn it counts
  against the turn's step budget and stops with the turn; a refused call
  throws (with the stop's `code`) without calling `fn`. No request or
  response is recorded. New type `ModelCallOutcome`.
- **The `step` kind and the run key in the ledger (migration
  `0026_run_key`).** `ledgerSpanKind` returns `'step'` for `step.execute
  <name>`, `LedgerSpanKind` gains `'step'`, and `STEP_SPAN_PREFIX` names the
  prefix (`./observability/lineage`). `adk_turns` gains `run_id` and
  `run_step_span_id`; `adk_telemetry` gains `run_id` (set on a run's steps
  and direct calls, NULL on a turn's own rows, its root row included); both
  get a partial index on `(run_id, ts) WHERE run_id IS NOT NULL`
  (`idx_adk_turns_run`, `idx_adk_telemetry_run`). `TurnRow` gains `run_id`
  and `run_step_span_id`, `TelemetryRow` gains `run_id`
  (`./observability/supabaseSpanExporter`). `adk_telemetry.kind` is plain
  text, so the new kind needs no constraint change, and
  `TELEMETRY_SCHEMA_VERSION` stays 2, as it did for 0016's columns.

### Unchanged

- A script run keeps its shape and its own key (`script.run`); inside a run
  its spans and its turns carry the run's key like any others.
- A turn outside a run writes the rows it wrote before, with NULL in the
  three new columns.

## 1.15.6 — 2026-11-08

**Fixed: a background job can only be changed by the claim that holds it.**
`claimNext` gives every claim its own token (migration `0025_task_claim_token`,
ADR 0157), and `renew`, `saveCheckpoint`, `finish` and the new
`requeueInterrupted` match it, along with the worker id, `running` status and
a lease that has not run out, so a worker that lost a job can no longer finish
it, clear its checkpoint or end the next worker's run. An expired lease is
refused before `recover()` has run, and every exit from `running` clears the
claim in the same write. `finish` now answers `accepted` or `lost`: a lost
finish reports no success, writes no record and leaves the checkpoint alone,
on Postgres and, within what a file can promise, on the JSON store. The worker
(`melchizedek-worker`) runs one renewal at a time, trusts only the last lease
the store confirmed, stops as soon as it cannot confirm it, tells a lost claim
from SIGTERM and from a model error, and reaps expired leases between polls on
Postgres. The token sits beside `record`, so `task_get`, `task_list` and the
operator view never show it.

Additive on `melchizedek-agents/tools/taskTools` and `./storage/postgres`:
new `JobClaim`, `ClaimedTask`, `FinishResult`, `FencedTaskBackend` and
`requireFencedBackend`; `OwnedTask` gains an optional `claim`;
`TaskBackend.finish` widens to `Promise<void | FinishResult>`; `applyFinish`
returns `FinishResult`; `postgresTaskBackend`, `fileTaskBackendWith`,
`fileTaskBackend` and `PostgresStorage.taskQueue` are typed
`FencedTaskBackend`. A custom `TaskBackend` written against the earlier shape
still type-checks, but the built-in worker requires `FencedTaskBackend` and
refuses any other. On both built-in backends a job that carries no `claim` is
`lost`, never written.

Rolling upgrade, in this order: apply migration 0025 (additive and nullable;
old workers keep running against it, and the A2A server refuses a database
below the shipped schema version, so this also precedes any new server); stop
or drain every old worker; start the new workers. An earlier release neither
writes nor checks the token, so the guarantee holds only once the old workers
are gone. A job an old worker left running has no token: it is left alone
while its lease lives, recovered once it expires, and fenced from its next
claim.

**Fixed: signing out of ChatGPT wins over a sign-in or refresh still in
flight.** Tokens no longer come back after a sign-out, two sign-ins at once
leave one session, a cancelled sign-in stores nothing, and a lock left behind
by a crash no longer holds up the next sign-out (ADR 0158). The credential
file carries a lifecycle `epoch`, read as zero when absent: a committed
sign-in and every sign-out advance it, and each result is written only if the
epoch the work started under still stands, under a short lock never held
across the browser or the network; refresh keeps its one-at-a-time flight on
its own lease (`<file>.refresh.lock`). `signIn`, `signOut` and
`chatGptSignInStatus` now report the epoch (`SignInResult.epoch`, the new
`SignOutResult` with its `epoch`, `ChatGptSignInStatus.epoch`, and
`StoredSignIn.epoch` in the file); none of them returns a token. `signIn` has
a new failure code, `superseded`, for a sign-in a sign-out or a newer sign-in
overtook; `discover` takes an optional `signal`; `clearTokens` is gone from
`lib/chatgpt/store.ts`, an unguarded write. `lib/chatgpt` is outside the
exports map, but the desktop app loads it by path from `dist/lib/chatgpt/`,
so its changes are recorded here. The file stays `version: 1`, an older
engine can read it, and no migration is needed.

## 1.15.5 — 2026-11-07

**Added: `memory_preload_queries`, standing recall for a syndicate's core
memory.** Up to 8 queries a long-term syndicate declares; before each
request, `preload_memory` also recalls up to 2 records for each, after the
records the message itself recalls and without repeats (ADR 0156). They run
once per silo per turn; `load_memory` is unchanged. The search request gains
an optional `purpose: 'preload'`, and `ToolContext.searchMemory` an optional
second argument carrying it.

**Changed: the Patient Advocate keeps a whole-person profile.** Its
`memory_extraction_rules` file every record under one of fourteen profile
domains (identity, conditions, medications, allergies, results, care-plan,
care-team, symptoms, nutrition, lifestyle, psychology, values, support,
communication). The domain word opens the record's text and is never an index
key, keys stay specific, and each record holds one fact, so a correction
retires only the record it is about. Records name whose they are when the
user is a caregiver. Psychology records hold the person's own words or an
observed pattern with its evidence, never a label or diagnosis. A
`profile_domains` variable resolves into both the extractor's rules and
Asclepius's new `<patient_profile>` section, which uses the domains when it
answers, notes personal facts as they arrive, and asks for a missing domain
one at a time; `never_store` drops identifiers, contact and payment details.
Its `memory_preload_queries` bring allergies, current medications,
communication, values, support and psychology into every request.

**Fixed: memory extraction is no longer cut off by its own thinking.** The
extractor's default output cap rises from 4096 to 16384 tokens and it thinks
at `low` effort (`reasoning` on `modelExtractor`). On a thinking model the cap
covers thinking: the default extraction model spent 3-4k tokens thinking on a
short transcript, so records were truncated and the rest never stored. A call
that still reaches the cap drops its unfinished last line, which could parse
as a whole record, and logs a warning (`onTruncated`).

## 1.15.4 — 2026-11-07

**Changed: the Research example's step cap is 24, up from 16.** At 16 a
question that needs a full landscape (a phase 3 trial's results against its
field) ran out of steps before it answered. The three-step research budget
is unchanged; 24 is the runaway backstop only.

**Changed: seven starter prompts are written in the same register as the
rest.** `critic`, `image_production`, `syndicate`, `style_council`,
`current_events`, `connectors` and the `account_memory` template lose
capitalised and bold emphasis (MUST, NEVER, EXACTLY, `###` headings) for
plain rules with their reasons; the critic's gate reads as two score bands,
and `connectors` gains its `TASK:` line. No route, tool, schema or
threshold changed.

**Changed: the Prompt Writer knows the whole syndicate file and writes in
controlled language.** A `syndicate_rules` variable, read by the Architect,
the Writer and the Auditor, lists every coordination form (delegation,
`dispatch:`, `workflow:`, `script:`), nesting, root and agent key, registry
tool, where an output schema belongs, and the code controls that enforce a
prompt's limits. `prompt_checklist` gains rule 11 (STE-inspired wording) and
rule 12 (loops: objective, state, steps, evaluation, limits, final output,
and the code control behind each limit); a repair keeps a pasted prompt's
capitals labels, and its regression test is written Given, When, Then.

## 1.15.3 — 2026-11-07

**Changed: the Research example spends model steps, not searches.** Its
routes no longer hold `check_retraction` (literature results flag retracted
work and the `science` guard checks every identifier an answer prints) or
`survey_field`; `cited_by` stays on `landscape` alone, and `landscape` gains
`web_extract`, so a number an abstract lacks is read from the paper instead
of searched for again. A shared `tool_budget` asks for independent calls in
one step and at most three research steps, and `max_steps: 16` is the
backstop. Both tools stay in the engine and on the MCP science server.

## 1.15.2 — 2026-11-06

**Fixed: a turn's usage and cost left out `generate_image`.** The tool called
Gemini's image model outside the tracer, so its tokens never reached the
turn's usage or the ledger's `cost_usd`. The call is now an `llm.request`
through `traceLlmGeneration`, like every other model call: its tokens count in
the turn's usage, it counts against `max_steps`, and a cancelled turn stops it
before the request. Migration 0024 adds the price row for
`gemini-3.1-flash-image-preview` ($0.50 in, $60.00 out at the image rate,
$3.00 thinking, from Google's page for `gemini-3.1-flash-image`;
`verified_at` NULL, since the preview id is not listed). A typical image costs
about $0.08. Apply it with `npx melchizedek-db apply` before upgrading; without it,
a turn that made an image prices NULL.

## 1.15.1 — 2026-11-06

**Fixed: a conversation stuck on Anthropic after an approval** (ADR 0155).
When one model step made several tool calls and one of them required
approval, the calls beside it ran but their results were never stored. After
the approval the history held the step's calls with only the approved one
answered, and Anthropic refused every later request with `tool_use ids were
found without tool_result blocks immediately after`. The loop now stores the
other calls' results before the approval request. The request builder also
gives any call the history leaves unanswered an error result: an approval
the person moved on from by typing a new message, a run that ended between a call and its
result, and sessions stored before this release, which recover without
editing. Gemini, which accepted the unanswered calls, sees the same history
plus those results.

## 1.15.0 — 2026-11-02

**Breaking — read before upgrading**

- **Compaction and masking are on for every agent** (ADR 0152, 0154). A
  `context:` block used to be allowed on delegates only and nothing
  compacted unless it set `compact_after_tokens`. Now every agent compacts
  when a request passes 60% of its model's context window
  (`lib/models/contextWindow.ts` holds the table; an unknown model counts
  as 100k; an Ollama model reads its own context length, default 4,096),
  and a tool result older than the last 6 events and longer than 1,000
  characters goes to the model as a stub it can fetch back with
  `recall_tool_result`. `context: off` on an agent restores the old
  behaviour; `compact_after_tokens: 0` and `mask_over_chars: 0` switch
  the two off separately; `keep_recent_events` and `summary_model` are
  the other keys. A request the provider refuses as too long is retried
  once after a forced compaction.
- **A `defineTool` result is capped at 20,000 characters** unless the spec
  sets `maxResultChars` (0 lifts the cap). A tool that returned more now
  returns the head and a note saying so.

**The prompt prefix is stable** (ADR 0151). Text that changes between an
agent's requests (`preload_memory`'s recall) leaves the system prompt for
`ModelRequest.turnNotes`, which every adapter places after the history, so
a provider's prefix cache covers the tools, the system prompt and the
history. An `InstructionTool` marked `volatile: true` writes there. The
Claude adapter sends `cache_control: { type: 'ephemeral' }` on Anthropic's
own API.

**The summary is sectioned and anchored** (ADR 0153): Intent, Stated facts,
Decisions, Artifacts, Open, Last state, written from the previous summary
and the new span only, tool calls and results included, within 1,200 words.
A summary the model fails to write is skipped (the turn goes on with the
full history, and the span records `compaction.skipped`) instead of
replacing the history with nothing. A compacted event carries
`summaryFormat: 'sections/1'`; the summary's own model call carries
`llm.purpose: compaction` and `llm.compaction.events`.

**`CapabilityReport.contextWindow`** says how many tokens a model's context
holds, when the table knows the model.

**The server image is published with every release** (ADR 0149).
`ghcr.io/jhwadman/melchizedek-serve:<version>` (and `:latest`) for
linux/amd64 and linux/arm64, with a build-provenance attestation; the
GitHub Release carries its digest as `melchizedek-serve-v<version>.digest`.
Pull by that digest.

**A syndicate in one environment variable.** `melchizedek-serve` (and
`startServer` from `melchizedek-agents/server`) reads
`MELCHIZEDEK_AGENT_YAML`, the whole syndicate file base64-encoded, and
serves it as `MELCHIZEDEK_AGENT_ID` (default `agent`) and as the default
syndicate, from a private directory that becomes the agents directory. A
definition that does not load stops the boot. It refuses
`MELCHIZEDEK_AGENTS_DIR` beside it, a syndicate argument other than its
own, and a nested `yaml_reference` its `bundled_references` does not carry.
Unset, nothing changes.

**The `Dockerfile` builds again.** `npm ci` ran the package's own
`prepare` (the build) before the sources were copied, so `docker build`
failed; both stages now install with `--ignore-scripts`.

**The registry works on any Postgres** (ADR 0150). With `DATABASE_URL`, the
server loads `registry:<id>` and `A2A_REGISTRY_AGENTS` rows from that
database (in `MELCHIZEDEK_DB_SCHEMA` when it names one) instead of over the
Supabase API, and `melchizedek-registry` publishes, rolls back and retires
there too. Without `DATABASE_URL`, nothing changes. In the library:
`melchizedek-agents/registry` exports `postgresRegistryReader(pool)` and its
functions take a supabase-js client or anything with pg's `query` (a
`pg.Pool`, PGlite); `loadSyndicateFromRegistry(id, { registry })` reads
through a `RegistryReader`; `postgresStorage` returns `registry`, and
`createA2AApp` reads `storage.registry` when it is given. A deployment that
sets both `DATABASE_URL` and Supabase credentials, for different databases,
now reads the registry from `DATABASE_URL`'s.

## 1.14.0 — 2026-11-01

**Files in a message.** The A2A server takes inline file parts (`raw`, or 0.3's
`file.bytes`): images and documents the agent's model reads go to it as blobs,
text types as a text part, and anything else ends `rejected` naming what it
does read. `A2A_MAX_FILE_BYTES` (default 10 MiB) caps one message's files, and
0 restores the old refusal; `A2A_BODY_LIMIT` now defaults to what holds that
limit as base64. A file by URL is still refused. The agent card's
`defaultInputModes` lists the types.

**`attachmentSupport(model)`** (from the barrel) says which file types a
model's path takes and how large, for a caller that converts a file first.

**Claude reads PDFs.** A `application/pdf` blob is a `document` block; it was
dropped. The chat-completions adapters no longer label a non-image blob as an
image, which failed the whole request; it is left out with a warning. A failed
call's recorded request keeps a file's size, not its bytes.

## 1.13.0 — 2026-10-24

**A Prompt Writer template.** `templates/prompt_writer.yaml` writes
production prompts for an agent or a whole syndicate from a plain
description, or diagnoses and rewrites a prompt someone pastes. An Editor
runs a bounded loop: an Architect settles the topology, capabilities and
trust boundary on a design sheet, a Writer writes every prompt in the
Lyceum block anatomy (tool and MCP doctrines, subagent descriptions,
`require_approval` on writes, one `[NEEDS: …]` variable per missing fact),
and an Auditor checks it against a ten-rule checklist (`prompt_checklist`)
and, when YAML is asked for, a verified skeleton (`yaml_shape`). Every
agent runs on `gemini-4-argon`; session memory keeps the design across
turns. Its prompts were written by `gemini-4-argon` from the course's
lessons. Run live 2026-10-23: a two-agent MCP design whose YAML loads, a
prompt repair that the Auditor sent back once, and the off-topic reply.

## 1.12.0 — 2026-10-23

A minor release: TypeSafe's Jev joins the providers as a decision model, and
one gateway key is the first thing the setup offers.

**TypeSafe Jev is a provider** (ADR 0144). `jev-*` ids route to the new
`JevAdapter` (exported from `melchizedek-agents/model`, beside
`DeepSeekAdapter`), against `https://api.typesafe.ai/v1/systemone` with
`TYPESAFE_API_KEY` (`TYPESAFE_BASE_URL` for a proxy); `jev-latest` is the
default (`DEFAULT_JEV_MODEL`). Jev is not a chat model: it answers an
agent's `output.schema` as typed decisions with calibrated probabilities,
in about a tenth of a second, at $0.042 per million input tokens and nothing
for output. The schema is the request: a boolean property becomes a yes/no
question, a string with `enum` or a `oneOf` of described constants a
choice, an integer whose `oneOf` describes the levels 0..n-1 a score; the
instruction and the conversation are the state; the final is the schema's
object with the raw answers under a reserved `jev` key. The same call from
code is `decide()`, typed on its questions (`noul`, `choice`, `score`), with
`questionsFromSchema` and `objectFromAnswers` beside it. Jev takes no tools,
no reasoning, no streaming and no images, and says so in the capability
matrix; an agent with no schema, or with a property Jev cannot decide, fails
before any call (`TYPESAFE_SCHEMA_REQUIRED`, `TYPESAFE_SCHEMA_UNSUPPORTED`,
naming the property). The starter pack gains `classifier.yaml`, a
support-triage classifier on `jev-latest` (`npm run syndicate:classifier`).
The doctor, the setup guide (`ONBOARDING.md`), `.env.example`, the
`model_overrides` keys (`typesafe`), the onboarding skills and the skill
briefs know it. Run live through Vercel AI Gateway (the classifier and
every id, 2026-10-23); TypeSafe's own API and OpenRouter not yet.

**A gateway serves Jev too.** With no `TYPESAFE_API_KEY`, `MODEL_GATEWAY`
serves `jev-*` ids on the gateway's own System One route: Vercel AI
Gateway's `/typesafe/v1/systemone` as `typesafe-ai/jev`, OpenRouter's
`/api/v1/systemone` as `typesafe/jev-1.14` (`MODEL_GATEWAY_MODEL_MAP` fixes
an id). The gateway's `slugs` table has a `typesafe` entry and each gateway a
`systemOne` route (`GatewayInfo`).

**The gateway settings read through the credential source.**
`MODEL_GATEWAY`, `MODEL_GATEWAY_BASE_URL` and `MODEL_GATEWAY_MODEL_MAP` are
read with `credentialValue`, as the key already was (ADR 0133), so an
embedding application that holds them in a keychain, not the environment,
turns the gateway on too.

**The gateway can come first** (ADR 0145). `MODEL_GATEWAY_PREFER=gateway`
sends every cloud id through the configured gateway even beside its direct
key (one bill, one dashboard); `MODEL_GATEWAY_EXCEPT=gemini,xai` names the
providers that take the opposite of the preference either way (Gemini kept
on its own key for grounding under `prefer=gateway`; Grok sent through the
gateway under the default). Unset, nothing changes: a direct key wins.
Ollama and an A2A caller's own key stay direct; a preferred path that is
not funded falls back to the other; the doctor names a misspelt preference
or an unknown provider. `gatewayPreference`, `gatewayExceptions` and
`providerTransport` are exported from `melchizedek-agents/registry`.

**A gateway searches and embeds** (ADR 0146). On the gateway path an
agent's `web_search` is no longer dropped: Vercel AI Gateway runs its
server search tool (`vercel:exa_search` by default) and OpenRouter its web
plugin (the provider's native search where the model has one, else Exa),
whose `url_citation` annotations the chat-completions base now keeps as the
final's `grounding.citations` (`groundingOf`). `MODEL_GATEWAY_SEARCH` names
the engine or turns it off; `x_search` and `collections_search` stay
dropped. Long-term memory's embedder goes through the gateway's
`/embeddings` when the gateway carries the same model (Vercel:
`google/gemini-embedding-001`, `openai/text-embedding-3-small`; OpenRouter:
OpenAI's) and the provider's own key is absent or the gateway is preferred,
so the vectors stay the model's own. `GatewayInfo` gains `search` and
`embeddings`; `gatewaySearch`, `gatewaySearchProblem` and
`gatewayEmbedding` are exported from `melchizedek-agents/models/gateway`;
`gatewayConfig`, `gatewayPreference`, `gatewayExceptions` and
`gatewayWanted` take an optional `env`. The capability matrix's gateway
row reads `native_search` as degraded, with the note.

**A gateway's search is bounded, and a memory store can be re-embedded**
(ADR 0148). `MODEL_GATEWAY_SEARCH_RESULTS` (default 3) is passed as each
gateway search engine's count, Exa on its instant type and Perplexity under
a token cap, since the results are billed as prompt tokens (an unbounded Exa
search measured about 20,000 of them). `npm run memory -- reembed` re-embeds
every stored fact with the environment's embedder in id-ordered pages and
records the new model last (`MemoryStore` gains `listFacts`,
`updateEmbeddings`, `setEmbedder`; migration 0023 gains
`melchizedek_memory_set_embedder`), under an advisory lock on
`DATABASE_URL`. The setup note and the env template state the posture: a
gateway is for billing and breadth, not for grounding; keep the searching
provider on its own key. The lockfile moves `body-parser`, `fast-uri` and
`ip-address` past their advisories (no API change).

**A memory store records its embedding model; the doctor says what embeds**
(ADR 0147, migration `0023_memory_embedder`). On its first successful write
the memory service records the provider, model and dimension the store's
vectors come from, and at start it refuses an embedder whose model differs,
naming the recorded one and the two ways out (set the embedder back, or
re-embed every fact); a gateway's spelling of the same model passes. The
doctor gains a `memory` line from `embedderPlan` (exported from
`melchizedek-agents/memory`): what embeds long-term memory, on which path,
or what to set, with OpenRouter's documented answer
(`MEMORY_EMBEDDING_PROVIDER=openai`, `text-embedding-3-small` at 768) and
the re-embed caveat (`memoryProvidersFromEnv` is exported there too). `MemoryStore` gains optional `embedderRecord` and
`recordEmbedder`; `db/hardening.sql` locks the new table like the others.

**One gateway key is the first thing offered.** `.env.example` opens with
the `MODEL_GATEWAY` block (one Vercel AI Gateway or OpenRouter key for every
cloud model whose direct key is absent), the README's cloud quick start
leads with it, and the keys onboarding skill suggests it first when a person
has no preference. The routing rule is unchanged: a direct key beside it
always wins for its provider.

**Price rows for Jev** (migration `0022_typesafe_jev_pricing`): `jev-latest`,
`jev-preview`, `jev-1.14.0` and `jev-1.13.0` at $0.042 input, $0 output. An
existing row is never overwritten.

## 1.11.1 — 2026-10-22

**Price rows for `grok-4.3`, `gemini-embedding-001` and `gemini-3.5-flash`**
(migration `0020_embedding_flash_grok_pricing`). Ledgers held calls of these
models priced NULL for want of a row. `grok-4.3` is checked against xAI's
list (its rate under 200k prompt tokens); the two Gemini rows come from
sources other than Google's current page, which no longer lists them, so
their `verified_at` is NULL. An existing row is never overwritten.

**`gemini-3.8-flash` and `grok-4.7` at their vendors' lists** (migration
`0021_correct_gemini_flash_grok_rates`). Both were 0015 placeholders:
`gemini-3.8-flash` is now $0.75 / $0.075 cached / $3.75 (was $0.30 / $2.50;
Google lists a rise to $1.50 / $0.15 / $7.50 from 2027-01-01), `grok-4.7`
$2.00 / $0.50 / $6.00 (was $3.00 / $15.00). A row changes only while it is
still the seed, at the seed's rates; an operator's rate is kept. Calls
already priced keep the rate they were written at.

## 1.11.0 — 2026-10-22

A minor release: DeepSeek joins the providers, and Kimi calls are priced.

**DeepSeek is a provider** (ADR 0143). `deepseek-*` ids route to the new
`DeepSeekAdapter` (exported from `melchizedek-agents/model`, beside
`KimiAdapter`), against `https://api.deepseek.com` with `DEEPSEEK_API_KEY`
(`DEEPSEEK_BASE_URL` for a proxy); `deepseek-flash` is the default
(`DEFAULT_DEEPSEEK_MODEL`), `deepseek-v4-pro` the deeper, text-only tier.
Tool calling, delegation, streaming, vision on `deepseek-flash`, and
thinking across a tool loop: on a request with tools, every earlier
assistant message carries its `reasoning_content`, as DeepSeek requires.
`reasoning: none` turns thinking off; other levels go as `reasoning_effort`
low, high or max. Structured output is JSON mode (the schema is asked for in
the system message and validated by the engine), forced `tool_choice` is
weakened to auto, and `web_search` is dropped with a warning. Without the
key, `MODEL_GATEWAY` serves the ids as `deepseek/<id>`. The doctor, the
setup guide (`ONBOARDING.md`), `.env.example`, the `model_overrides` keys
(`deepseek`) and the model zoo (a seventh agent, `deepseek`) know it, as do the onboarding skills
(`melchizedek-onboard`, `melchizedek-onboard-keys`) and the skill briefs. Not
yet run live.

**Price rows for DeepSeek and Kimi** (migration
`0019_deepseek_kimi_pricing`). DeepSeek's rows hold its peak rate (double
the off-peak list), so a budget never underestimates a call; the Kimi
family (`kimi-k3`, `kimi-k2.6`, `kimi-k2.7-code`,
`kimi-k2.7-code-highspeed`) gets its first rows. An existing row is never
overwritten.

## 1.10.3 — 2026-10-21

A patch release: the starter pack's fact-checking example is renamed.
`config/agents/examples/augustin.yaml` is now
`config/agents/examples/current_events.yaml`, with `syndicate_name:
"Current Event Aggregation"`; its prompts no longer carry a persona name.
What it does is unchanged: an X researcher and a web researcher report to
a tool-free arbiter. In a clone, `npm run syndicate:augustin` is now
`npm run syndicate:current-events`. No API changes.

**Read before upgrading:** a project that runs the shipped file by its old
id (`--syndicate augustin`, or `augustin` in `A2A_SERVED_AGENTS`) now names
`current_events`. A registry row or a project file of your own named
`augustin` is not affected.

## 1.10.2 — 2026-10-21

A patch release: a process that ran the code sandbox could fail to exit.
`runInSandbox` (`melchizedek-agents/sandbox`, used by `run_code` and
`script:`) started each worker with V8 heap caps; with them, a garbage
collection a background compile job requested while the worker was exiting
could deadlock Node's task drain (nodejs/node#54918), so that worker never
exited and its process stayed alive after its work was done. The worker now
runs without `resourceLimits` (ADR 0142); a run's memory is still bounded by
its wasm memory limit (default 64 MB). No API changes.

## 1.10.1 — 2026-10-21

A patch release: `zod` is pinned exactly again (`4.6.7`). 1.10.0 named it
as `^4.6.7`, so a consumer could resolve a newer zod than the one the
engine was tested with; nothing else changes.

## 1.10.0 — 2026-10-20

A minor release for deployments: a served syndicate takes end-user
feedback at POST /feedback into the ledger (ADR 0140), budgets report
their state and can stop on a caller's own rule, and the job queue has a
read model with a retry.

### Added

- **End-user feedback, `POST /feedback` and `POST /<agentId>/feedback`
  (ADR 0140).** A product's thumbs or 1–5 rating of a served turn, named by
  its A2A `taskId` or its `traceId`, with an optional `comment` (≤ 4,000
  characters) and `userId`, lands in the ledger as one `adk_labels` row:
  `ref = trace_id = <trace id>`, `labeler = 'end-user'`,
  `fields = { score, userId }`, `note` = the comment through the telemetry
  redactor. Behind the bearer, the authenticator and the task rate limit,
  with a 32 KB body limit, the caller's own turns only, and one label per
  (turn, user) per minute. New option `storage.feedback`; `postgresStorage`
  supplies it when `ledger` is on. New subpath
  `melchizedek-agents/a2a/feedback` and barrel exports: `parseFeedback`,
  `feedbackRow`, `postgresFeedbackStore`, `END_USER_LABELER`, types
  `FeedbackStore`, `FeedbackRow`, `FeedbackScore`, `FeedbackTurn`.
- **Budget hooks.** `budgets(config, opts)` takes `onBudgetState(state)`,
  called with each subject's day totals, limits and level (`ok`, `warn`,
  `over`) after every task and when a task arrives over a limit; `warnAt`
  (default 0.8); and `hardStop`: `true` (default, as before), `false`
  (limits only report), or a function returning a refusal reason, asked at
  admission (a local server's own spend check). New types `BudgetState`,
  `BudgetLevel`, `BudgetOptions`, `HardStop`.
- **The job queue's read model.** Migration `0018_queue_view` adds the view
  `melchizedek_task_queue`: one row per background job with `attempts`,
  `retries`, `max_attempts`, `dead_lettered`, `last_error`, the lease and
  the checkpoint. `postgresStorage().retryTask(owner, id)` queues a failed
  or cancelled job again with its attempts reset (`applyRetry` in
  `lib/tools/taskTools.ts`, the rule `task_update`'s `queued` applies).
  The view is revoked from the API roles in the migration and in
  `db/hardening.sql`.

## 1.9.0 — 2026-10-20

Not published on its own: these changes ship in 1.10.0.

A minor release for observability: the ledger keeps a turn's span tree
with cache tokens and their prices (ADR 0139), and a syndicate's YAML
and an A2A request can label a turn with metadata, with a hook on every
task state (ADR 0141).

The ledger keeps a turn's span tree, counts prompt-cache tokens, and
prices them at their own rates (ADR 0139). **Apply the schema before
upgrading the engine:** `npx melchizedek-db apply --telemetry` runs the
new migrations 0016 and 0017 and `db/telemetry.sql`; the sinks write the
new columns, so a ledger without them refuses the rows (they are spooled
to the dead-letter file, and `telemetry:replay` re-sends them once the
schema is applied). Rows written before keep NULL in every new column.

### Added

- **The span tree in `adk_telemetry` (migration `0016_span_tree`).** Every
  span of a turn gets a row: the root, `agent.invoke <name>`, `model.call`,
  `llm.request`, `tool.execute <name>`, `script.invoke` / `script.call`,
  `workflow.invoke` / `node.execute`. New columns `parent_span_id` (the
  nearest ancestor that has a row, read from the tracer's lineage when the
  span starts and recorded as `ledger.parent_span_id` where it differs
  from the direct parent), `kind` (`turn | agent | model | tool | script |
  node`) and `error`; index `idx_adk_telemetry_parent`. A `model.call` row
  carries no tokens and no payload (its `llm.request` rows and
  `adk_payloads` hold them). New exports on `./observability/*`:
  `ledgerSpanKind`, `LedgerSpanKind`, `LEDGER_PARENT_ATTRIBUTE`
  (`lineage`); `isLedgerSpan`, `ledgerParentOf`, `spanFailed`, and the
  new `TelemetryRow` / `TurnRow` fields (`supabaseSpanExporter`).
- **Tool arguments and results on tool spans.** `tool.args` and
  `tool.result`, JSON, run through the telemetry redactor and then cut at
  8,192 characters (`TOOL_ATTRIBUTE_MAX_CHARS`, with
  `tool.args_truncated` / `tool.result_truncated`), on the loop's tool
  calls and a tool node's. `OTEL_EXPORT_CONTENT=off` drops `tool.result`
  as it drops `tool.args`.
- **Cache tokens and finish reasons.** `llm.request` records
  `llm.tokens.cache_read` and `llm.tokens.cache_write` (parts of
  `llm.tokens.input`, set when the provider reports them) and
  `llm.finish_reason`; `model.call` records `llm.finish_reason` too.
  `adk_telemetry` and `adk_turns` gain `cache_read_tokens` and
  `cache_write_tokens` (a turn's summed over its calls; the root span's
  `syndicate.tokens.cache_read` / `.cache_write`), and `syndicate.usage`
  carries `cache_read` / `cache_write` per model. `LlmCallMeta.source`
  lets a caller of `traceLlmGeneration` hand the contract response each
  `LlmResponse` came from, which is where a cache write is read.
- **Cache pricing (migration `0017_cache_pricing`).** `model_pricing`
  gains `cache_read_per_mtok` and `cache_write_per_mtok` (NULL prices the
  token as input, so every existing row prices as before);
  `melchizedek_cost_usd(model, input, output, thinking, cache_read,
  cache_write)` prices them (the four-argument form stays);
  `melchizedek_usage_cost` and the ledger trigger read them. Seeded from
  the vendors' lists, checked 2026-10-20: the Anthropic rows 0015 seeded
  gain their cache rates (5-minute write) while they still hold 0015's
  rates, `claude-opus-5-5` and `claude-sonnet-5-5` are added, and OpenAI's
  `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol` /
  `-terra` / `-luna`, `gpt-5.5`, `gpt-5.4` (under-272K rates), `gpt-5.2`,
  `gpt-5.1`, `gpt-5`, `gpt-5-mini`, `gpt-5-nano` get rows. Gemini, Grok and
  Kimi rows get no cache rates.
- **`metadata:` in the syndicate YAML (ADR 0141).** `{ key: value }` on
  the syndicate and on any agent: strings (at most 256 characters),
  numbers or booleans, at most 32 keys, each key
  `[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}`. The syndicate's become
  `meta.<key>` on every root span of a turn, so on
  `adk_turns.attributes`; an agent's become `meta.agent.<key>` on its
  `agent.invoke` span. A value shaped like a key or token is dropped at
  load with a warning (`LoadSyndicateOptions.onWarning`) naming the key,
  never the value; string values pass through the telemetry redactor. An
  attribute an in-process caller passes in `trace.attributes` wins a key
  both name. `config/agents/syndicate.schema.json` is regenerated.
- **Per-request metadata over A2A (ADR 0141).** `X-Melch-Meta-<key>`
  headers and the scalar entries of the A2A message's `metadata` object
  become `meta.<key>` on the turn's root span, with the YAML's limits and
  redaction; at most 32 keys a turn, the YAML's first. A header wins a key
  both name; a key the YAML declares, or one starting `agent.`, is never
  taken from a request; a credential-shaped value is dropped with a
  warning. A malformed `X-Melch-Meta-*` header is refused with 400; a
  message entry that is not metadata is skipped. `A2AContext.meta` holds
  the checked headers.
- **`A2AAppOptions.onTaskState(record)` (ADR 0141).** Called after each
  new state the executor publishes, with
  `{ taskId, contextId, state, syndicate, agentId, traceId?, at }`:
  `submitted`, `working` (with the first progress line), then the state
  the task ends in. Barrel types `TaskStateRecord`, `TaskStateName`,
  `Metadata`, `MetadataValue`; the helpers are in
  `melchizedek-agents/observability/metadata`.

### Docs

- `tasks/get` and the states a polling caller reads, in DOCUMENTATION.md
  §6 and the A2A wiki doc.

## 1.8.0 — 2026-10-18

A minor release that gives a repository a manifest (ADR 0138). A
`melchizedek.json` at the root names the agents folder, the exact engine
version the project is written for, and how each syndicate ships; the
bins find it on their own, `melchizedek-doctor` checks the pin, and the
desktop app opens a repository through it. Nothing changes for a
deployment that sets `MELCHIZEDEK_AGENTS_DIR`.

### Added

- **The project manifest, `melchizedek.json` (ADR 0138).** A JSON file at
  a repository's root naming its agents folder (`agents`), the engine
  version it is written for (`engine`, an exact pin), an `ignore` list,
  a `tests` folder, the env variable *names* it needs, and per-file
  shipping records (`syndicates.<file>.deliverable`,
  `publish: { kind: "registry", id }`). New subpath
  `melchizedek-agents/project` and barrel exports: `findProject`,
  `loadProject`, `parseProjectManifest`, `resolveAgentsDir`,
  `listProjectSyndicates`, `checkProject`, `projectManifestSchema`.
- **The agents directory reads the manifest.** Every loader and bin
  resolves it as: explicit option, `MELCHIZEDEK_AGENTS_DIR`, the nearest
  manifest's `agents` (not above the repository root), then
  `<cwd>/config/agents`. A deployment that sets the variable is
  unchanged.
- **`melchizedek-doctor` reports the project**: the engine pin against
  the running engine, a missing agents or tests folder, `ignore`
  patterns that match nothing, unset env names, and `syndicates` keys
  with no file. A pin mismatch or a missing folder fails `--check`.

## 1.7.0 — 2026-10-17

A minor release that lets a syndicate hold code (ADR 0137). A `script:`
block is the fourth orchestration method: one JavaScript module, run in
a QuickJS sandbox on a worker thread, calls the syndicate's agents, its
allowed tools and the person as functions, so routing, per-call models
and human-in-the-loop change with a YAML deploy instead of an engine
release. Agents on any provider get `run_code`, the same sandbox as a
registry tool. Both are off until the operator sets
`MELCHIZEDEK_CODE_SANDBOX=on`; nothing changes for a deployment that
does not.

### Added

- **`script:` orchestration (ADR 0137 Part B).** `script: { source,
  models?, tools? }` at the root; cannot be combined with `dispatch` or
  `workflow`. The default export is called with `{ message, transcript,
  variables, agent, tool, askUser, parallel, now, random, log }` and its
  return is the answer; guards run on it once. `agent(name, input, {
  model?, reasoning?, temperature?, conversation? })` runs a declared
  agent (parsed JSON when it has an output schema, else text; a failed run
  throws into the script); `conversation: true` answers in the
  conversation as a dispatch route does. `askUser(id, question, {
  payload?, schema? })` pauses the turn `input-required` with the same
  `result.input` an `ask_user` node writes; the next message resumes the
  run by replaying its journal (one content-less event per call, stored in
  the conversation only when the run pauses) on the source the pause pinned, so a redeploy never breaks
  a waiting conversation. A resume whose calls no longer match fails
  `SCRIPT_DIVERGED`; a run past 1,000 calls fails `SCRIPT_CALL_LIMIT`.
  The schema refuses `require_approval`, the `ask_user` tool, local skill
  scripts and authorization_code grants on a script's agents (a pause
  inside a called agent cannot be replayed yet), `context:` and root
  `max_concurrency`; `mode: task` is allowed (a pause reached inside a
  called agent anyway fails `PAUSE_INSIDE_AGENT`). `{{token}}`
  interpolation skips `script.source`; the script reads the bound
  `variables`. `script.require_approval` gates `tool()` calls with the
  standard approval request (`result.approval`). Every `script.models`
  pairing is checked before the run (`SCRIPT_MODEL_INVALID`). Under
  `runDurableTurn` each call's journal event is a checkpoint boundary, so
  a stopped worker resumes mid-script. `agent()` calls report through
  `events.onAgentEvent`; spans `script.invoke` and `script.call`
  (exported to `adk_telemetry`, no arguments or results) trace a run, and
  each agent call's turn span carries `script.run` and `script.call.seq`.
  A `yaml_reference` to a script syndicate runs its whole script as a
  subagent, route or node, its pauses reaching the turn; `agent()` may
  call nested workflow, dispatch and script syndicates.
  `startEngineSpan` takes an optional parent context.
  `TurnStage` gains `'script'`; `SyndicateTurnResult.failedStage` may be
  `'script'`.
- **`run_code` (ADR 0137 Part A).** A registry tool: `{ code, input? }`,
  an ES module whose default export is called with `input`, returning
  `{ result, logs, error }`, each bounded at 20,000 characters. No
  network, files, host, clock or randomness. An agent's
  `run_code: { attach: true }` puts each run on the reply:
  `SyndicateTurnResult.codeRuns` and, on the A2A server, a `code_runs`
  artifact of `code_run` data parts. `DrainedRun` gains `codeRuns`.
- **The sandbox.** QuickJS (`quickjs-emscripten-core` and
  `@jitl/quickjs-wasmfile-release-sync`, both pinned at 0.32.0) on a
  worker thread per run: 64 MB memory, 1 MB stack, 5 s of compute (waits
  on the host not counted), a watchdog and the turn's signal terminate
  it; `MELCHIZEDEK_CODE_SANDBOX_WORKERS` (default 16) caps concurrent
  runs. A syndicate with a script or a `run_code` agent is refused with
  `CodeSandboxOffError` when a turn starts while the switch is off.
- **Package surface.** New subpaths `melchizedek-agents/script`
  (`runScript`, `ScriptFatal`, `SCRIPT_CALL_LIMIT`, and the journal reader
  `openRun` / `scriptPauseIn` with the `SCRIPT_*` marker keys and the
  `JournalEntry`, `OpenRun`, `ScriptCallRecord`, `ScriptPauseRecord`,
  `ScriptPinRecord` types) and
  `melchizedek-agents/sandbox` (`runInSandbox`, `codeSandboxEnabled`,
  `refuseWithoutSandbox`, `CodeSandboxOffError`, `SandboxHalt`,
  `DEFAULT_SANDBOX_LIMITS`). The barrel adds those plus
  `isScriptSyndicate`, `openRun`, `runCodeTool`, `RUN_CODE` and the types
  `ScriptConfig`, `ScriptHost`, `ScriptCallSite`, `JournalEntry`, `OpenRun`,
  `ScriptPauseRecord`, `ScriptPinRecord`, `ScriptRunInput`, `ScriptRunOutcome`,
  `SandboxLimits`, `SandboxResult`, `SandboxRunOptions`, `CodeRun`,
  `RunCodeOutput`.

### For melch-app

- An Electron build must list `quickjs-emscripten-core`,
  `@jitl/quickjs-wasmfile-release-sync` and `melchizedek-agents/dist/lib/sandbox`
  in `asarUnpack`: the wasm file and the worker script load from disk.

## 1.6.0 — 2026-10-15

A minor release for applications that show a turn as it runs and account
for what it costs. Delegated subagents report live through
`events.onAgentEvent`, with their path and the call that started them
(ADR 0135), and the ledger records dollars: `model_pricing` and `cost_usd`
on every turn and model-call row, computed at write time (ADR 0136).
Nothing changes for a consumer that passes no new callback; a ledger
deployment re-runs `npx melchizedek-db apply --telemetry` to get the
column.

### Added

- **Live events from delegated subagents (ADR 0135).** `TurnEvents` gains
  `onAgentEvent(event, branch)`: every event a delegated run yields, as it
  yields it (thinking and text partials, tool calls, results, the answer),
  at any depth, with `branch.agent`, `branch.path` (the delegation path from
  the caller at the top) and `branch.callId` (the caller's call that started
  it). New type export `AgentBranch` from the barrel and
  `melchizedek-agents/runtime`; `TurnControl` gains the optional
  `agentEvents` it is carried on. Passing the callback makes delegated runs
  stream; the stored sessions, `onEvent` and `onTextDelta` are unchanged.

- **Cost in the ledger (ADR 0136).** Migration `0015_model_pricing` adds
  `model_pricing` (USD per million tokens, `verified_at` per row, seeded
  from melch-obs's `pricing.toml`, `ollama/*` at zero) and the functions
  `melchizedek_cost_usd` and `melchizedek_usage_cost`. `db/telemetry.sql`
  adds `cost_usd` to `adk_turns` and `adk_telemetry`, filled at write time by
  a trigger (NULL for a model with no row), and `cost_usd` to
  `adk_kpi_daily`. The root span gains `syndicate.usage` (each model's
  calls and tokens). Re-run `npx melchizedek-db apply --telemetry`.

## 1.5.0 — 2026-10-15

A minor release that makes the engine embeddable in a single-process
application with no database server and no keys in its environment, and
adds local MCP servers. Embedded Postgres (PGlite) runs the schema and
`postgresStorage` unchanged (ADR 0130); the telemetry ledger can be written
to any Postgres through the storage's own pool (ADR 0131); an `mcp_servers`
entry can start a local server over stdio, behind an operator allowlist
(ADR 0132); an application supplies credentials from its own store through
one source asked by variable name (ADR 0133); and one variable,
`MELCHIZEDEK_DATA_DIR`, roots the engine's files (ADR 0134). Nothing
changes for an existing deployment that sets none of the new options. Two
fixes ride along: `inspect_image` with `OUTPUTS_DIR` set, and the ledger's
`engine_version` for an installed engine.

### Added

- **`postgresStorage({ turnLock })` and `inProcessTurnLock` exported from
  `melchizedek-agents/storage/postgres` (ADR 0130).** The storage uses the
  given lock instead of its advisory lock and opens no turn-lock pool. Pass
  `inProcessTurnLock()` when one process owns an embedded database such as
  PGlite behind pglite-socket, where every connection shares one session and
  an advisory lock excludes nothing. The default is unchanged.

- **The telemetry ledger on any Postgres (ADR 0131).**
  `postgresStorage({ ledger: true })` writes `adk_turns`, `adk_telemetry` and
  `adk_payloads` through the storage's own pool, with the rows, payload
  policy and redaction the Supabase sink uses; `close()` flushes it. The A2A
  bin turns it on with `TELEMETRY_POSTGRES=true` beside `DATABASE_URL`.
  New exports from `melchizedek-agents/observability/*`: `attachLedger`
  (tracer), `postgresLedgerClient`, `LedgerClient` and `LEDGER_TABLES`
  (supabaseSpanExporter).

- **Local MCP servers over stdio (ADR 0132).** An `mcp_servers` entry may give
  `command` (with `args`, `env`, `pass_env`, `cwd`) instead of `url`; the
  server is started over stdio, one process per spec for the life of the
  engine. It runs only when `MELCHIZEDEK_STDIO_MCP` lists the exact command.
  The child gets a minimal environment plus `pass_env` by name and `env`
  literals; a credential-looking `env` key is refused at load. New exports
  from `melchizedek-agents/tools/mcpToolFactory`: `loadStdioMcpTools`,
  `stdioCommandAllowed`, `stdioEnvironment`, `StdioMcpSpec`; `McpServerConfig.url`
  is now optional. `pass_env` reads through the credential source (below)
  before the environment, so a key held in an application's keychain reaches
  the server by name.

- **`setCredentialSource`, `credentialValue` and `CredentialSource` in the
  barrel (ADR 0133).** An embedding application supplies keys from its own
  store, asked by environment variable name (`ANTHROPIC_API_KEY`, …) before
  `process.env`, at each use and never cached. Every key read in the engine
  goes through it: the five adapters, the gateway, provider presence and
  `providerStatuses()`, endpoints, embeddings, the memory providers and the
  Gemini image and vision tools. Without a source, behaviour is unchanged.

- **`MELCHIZEDEK_DATA_DIR` (ADR 0134).** When set, the engine's on-disk
  defaults go under it: `outputs/` (generated images, the telemetry spool),
  `outputs/tasks.json` and `chatgpt-signin.json`. `OUTPUTS_DIR`,
  `MELCHIZEDEK_TASKS_FILE` and `MELCHIZEDEK_CHATGPT_SIGNIN_FILE` still win;
  without any, the defaults are unchanged.

### Fixed

- **`db/hardening.sql` applies on Postgres without Supabase's API roles
  (ADR 0130).** It revoked from `anon` and `authenticated` by name and failed
  where they do not exist (plain Postgres, PGlite). It now revokes from
  whichever of the two exist, through helpers in `pg_temp` that leave nothing
  behind; on Supabase the result is the same as before. RLS and the `PUBLIC`
  revokes apply everywhere.

- **`inspect_image` reads the image `generate_image` reported when
  `OUTPUTS_DIR` is set (ADR 0134).** It resolved `outputs/<file>` against the
  working directory and refused it whenever the outputs directory was
  elsewhere. A relative path is now read inside the outputs directory; the
  confinement is unchanged.
- **The ledger's `engine_version` is the engine's (ADR 0134).** It read
  `package.json` and the git commit from the working directory, so an
  installed engine reported the embedding application's version and commit.

## 1.4.0 — 2026-10-13

A minor release with two additions and no breaking change. OAuth consent
pauses now reach a turn from inside workflow nodes and resume there
(ADR 0128), and the starter pack gains the course capstone's agent,
`event_assistant.yaml`, with the capstone starter application in the
repository at `examples/capstone/` (ADR 0129). Nothing in the exports map,
the barrel or the YAML schema changes meaning; the one schema addition
refuses an `authorization_code` grant on an agent a `map` node runs, a
configuration that could only fail at run time before.

### Added

- **`examples/event_assistant.yaml`, the course capstone's agent (ADR 0129).**
  A keyless starter-pack syndicate on `ollama/qwen3.5:9b` that answers
  questions about one event from the information its caller puts in the
  message and one read-only MCP tool, and says when neither holds the
  answer. It is served to the capstone starter application, which lives in
  the repository at `examples/capstone/` (not in the package): a page, a
  dependency-free backend that sends `X-User-Id` from its own session, the
  tool's MCP endpoint, failure states and a seven-case evaluation pack.
  `npm run capstone:agent` serves it on the learner's machine with
  `HOST=127.0.0.1`, `ALLOW_PRIVATE_MCP=true` and `MELCHIZEDEK_CHATGPT_SIGNIN=off`
  as defaults, so a ChatGPT sign-in stored on the same machine no longer
  stops the local run (the agent runs on Ollama; ADR 0126 is unchanged).
  Nothing in the exports map, the barrel or the schema changes.

- **OAuth consent pauses inside workflow nodes reach the turn and resume
  (ADR 0128).** A workflow node whose tool needs the person's
  `authorization_code` grant now pauses the walk instead of failing: an agent
  node's own call, a delegated subagent under a node, and a node that is a
  nested workflow or a nested dispatch syndicate (and a workflow run as a
  dispatch route or delegated to). The turn ends `input-required` with
  `result.consent`, its `path` naming the agents from the node down when the
  request waits below it (the A2A `consent_request` part carries it as
  before). A message before the grant repeats the request and stores
  nothing; after the callback stores the grant, the next message resumes the
  waiting node with the user's own token, and no completed node runs again.
  Parallel branches each pause, and one message after the grant resumes
  them all. The schema now refuses an `authorization_code` grant on an agent
  a `map` node runs: a map item cannot pause the walk. The stored events,
  the interrupt names and the `runSyndicateTurn` signature are unchanged.

### Fixed

- **An SSE-only MCP server behind a bearer connects under `mcp_transport: auto`.**
  Such a server can answer the Streamable HTTP initialize POST to its stream
  URL with 401, which `auto` read as a refused credential and gave up, so an
  agent had to pin `mcp_transport: sse`. Now a 401 is followed by one SSE
  attempt with the same fetch, SSRF guard, redirect rule and bearer, when the
  server has no OAuth grant (no credential, or `MCP_BEARER_TOKENS`). If SSE
  fails too, the original 401 is reported, naming both attempts and no
  token. Under `mcp_auth` (or an `mcp_servers` entry's `auth`) a 401 keeps its
  meaning and never falls back; a 403 never falls back. The transport that
  worked is remembered per server URL for the life of the process (at most
  256), so later connections skip the probe.

## 1.3.1 — 2026-10-11

A patch for Sign in with ChatGPT, from its first live run on a ChatGPT plan:
turns on the sign-in now answer, a first sign-in keeps one host id, and a
plan without plan usage for apps is named as the reason a sign-in is
refused. Bin paths are written as npm stores them.

### Fixed

- **Sign in with ChatGPT answers again: a stream whose `response.completed`
  carries an empty `output` builds its final from `response.output_item.done`.**
  The plan-usage route (`store: false`) sends every finished item only as
  `output_item.done` and closes with an empty `output`, so on 1.3.0 a turn on
  the sign-in completed with no text and no tool calls. The Responses stream
  now keeps each finished item by `output_index` and uses them when the
  completed reply has none; a populated `output` (every keyed call) still
  wins. Found in the first live run on a ChatGPT plan (`gpt-5.5`,
  `gpt-6.1-sol`).
- **Bin paths are written as npm stores them** (`dist/scripts/<bin>.js`, no
  leading `./`). Same bin names and targets; npm 11 no longer warns at publish
  that each bin "was invalid and removed".
- **Sign in with ChatGPT keeps one host id from the first attempt.** The
  installation's `ext_agent_host_id` is written to the credential file (mode
  600) before the browser opens, as OpenAI's docs ask, so a first sign-in that
  times out or is cancelled no longer sends a new host id on the retry. A
  stored registration is never overwritten.
- **A refused ChatGPT sign-in says why.** `invalid_grant` on the
  authorization-code exchange, and `access_denied` (or another refusal) at
  the consent page, now print one line: the sign-in was refused, the most
  common cause is a ChatGPT plan or workspace that does not include plan
  usage for apps, and how to retry. The error codes are unchanged; a
  refresh's `invalid_grant` still means sign in again.

## 1.3.0 — 2026-10-10

Release 1.3.0 connects syndicates to the MCP ecosystem in both directions
and adds a local sign-in for OpenAI models (ADRs 0124–0127).
`melchizedek-mcp` serves each syndicate as an MCP tool to Claude Code, Codex
and any MCP client; an agent reaches official remote MCP servers over
Streamable HTTP, several at once, registering itself with an OAuth server
that has no pre-issued client; and Sign in with ChatGPT runs OpenAI models on
a person's own ChatGPT plan, on their own machine only. Server logs no longer
carry tool arguments or a person's words.

### Upgrade first

- **Log lines changed.** A tool call logs `→ Tool: <tool> by <agent> — args:
  <key names> (<n> bytes)` instead of `→ Tool: name(args)`; questions, routes
  and router fallbacks no longer quote text. Anything that parses the server
  log should read the tool name before ` by `.
- **A stored ChatGPT sign-in stops served surfaces.** If you sign in with
  `--chatgpt-signin` on a machine that also runs `melchizedek-serve`,
  `melchizedek-worker`, `createA2AApp` or `melchizedek-mcp --http`, they refuse
  to start while the sign-in would carry OpenAI ids. Set `OPENAI_API_KEY`, or
  `MELCHIZEDEK_CHATGPT_SIGNIN=off`, or sign out. Nothing changes without a
  sign-in.
- **`melchizedek-doctor --check` exits 1 on an unrecognised `MODEL_GATEWAY`.**
- **MCP servers are reached over Streamable HTTP first.** An existing
  `mcp_server_url` that only speaks SSE still works, after one extra request
  that the server refuses; pin `mcp_transport: sse` to skip it.

### Added

- **`melchizedek-mcp`: syndicates as MCP tools** (ADR 0125). A new bin
  serves each loaded syndicate as one MCP tool (`{ message, session_id? }`;
  the answer, then its `session_id`; `structuredContent.output` for a
  syndicate with an output schema) plus `melch_resume { session_id,
  approve?, answer? }` for a turn that paused on an approval, an `ask_user`
  question or an OAuth consent. stdio by default (`claude mcp add melch --
  npx melchizedek-mcp`, or a Codex `[mcp_servers]` table); `--http` serves
  Streamable HTTP at `/mcp` on 127.0.0.1:4100 and refuses a bind beyond
  loopback without `MCP_SERVER_SECRET` (32+ characters). Every call is one
  task through the A2A executor, so budgets, caps, the turn lock, deadlines,
  cancel (`notifications/cancelled`), guards and the ledger match
  `melchizedek-serve`; an approval is answered only by `melch_resume`'s
  explicit `approve`. Surface addition: the `melchizedek-mcp` bin and the
  `melchizedek-agents/mcp` export path (`createMcpServer`, `serveMcpStdio`,
  `mcpHttpApp`, `mcpBindProblem`, `toolNameFor`, `RESUME_TOOL`).
- **MCP over Streamable HTTP, several MCP servers per agent, and dynamic
  client registration** (ADR 0124). The MCP client posts the initialize
  request over Streamable HTTP, the spec's current transport, and falls back
  to the legacy SSE transport when the server answers with the spec's signal
  (a 4xx other than 401/403); existing SSE URLs keep working unchanged.
  `mcp_transport:` (beside `mcp_server_url`) or an entry's `transport:` pins
  `auto`, `streamable_http` or `sse`. New `mcp_servers:` lists several
  servers, `{ name, url, tools, auth?, transport? }`, each with the tools the
  agent may use from it; a tool name on two servers or shared with the
  agent's own tools is refused at load, and `require_approval` may name any
  server's tool. An MCP server's `authorization_code` grant may say
  `client_registration: dynamic` with no client id or endpoints: the
  authorization server is discovered (RFC 9728, RFC 8414), the deployment
  registers itself as a public PKCE client (RFC 7591) for
  `OAUTH_REDIRECT_URI`, the MCP server's URI goes as the RFC 8707 `resource`
  parameter, and the registration is kept sealed in the credential store
  (no migration). Every discovered host must be on `MELCHIZEDEK_OAUTH_HOSTS`
  before any request reaches it. Additive API: `lib/tools/oauthDiscovery.ts`
  (under the existing `./tools/*` export), `isSseFallbackSignal` and
  `McpServerConfig` in `mcpToolFactory`, `dynamicOAuthGrantsFor` in
  `oauthTools`, `OAuthClientSource` (accepted by `oauthConsent({ providers })`
  and `oauthRefreshProviders`), `OAuthClientConfig.resource`, and the
  `registration_failed` consent error. `OAuth2AuthConfig.token_url` is
  optional in its type (the schema still requires it unless the grant is
  dynamic). New example: `config/agents/examples/connectors.yaml`.
- **Sign in with ChatGPT, on your own machine only** (ADR 0126). OpenAI's
  documented plan-usage flow for open-source apps that run locally:
  `melchizedek-setup --chatgpt-signin` (or `melchizedek-chat --chatgpt-signin`)
  opens your browser, registers the engine as its own app with OpenAI
  (PKCE S256, a 127.0.0.1 callback), and stores the tokens mode 600 at
  `~/.melchizedek/chatgpt-signin.json` (`MELCHIZEDEK_CHATGPT_SIGNIN_FILE`),
  never inside a git repository. With no `OPENAI_API_KEY`, `gpt-*` and
  `o<digit>*` ids then run on your ChatGPT plan through the Responses API:
  streamed, not stored, without `temperature`, `top_p` or `max_output_tokens`,
  ranked above a gateway. Tokens refresh as they near expiry;
  `--chatgpt-signout` revokes them and `--chatgpt-status` shows where they are.
  `MELCHIZEDEK_CHATGPT_SIGNIN=off` ignores a stored sign-in. The engine never
  reads another app's sign-in (the Codex CLI's included).
- **Served surfaces refuse a ChatGPT sign-in.** `createA2AApp`,
  `melchizedek-serve` and `melchizedek-worker` refuse to start while a stored
  sign-in would carry OpenAI ids, naming the fixes; a call that reaches it on
  a served process anyway ends in `CHATGPT_SIGNIN_LOCAL_ONLY`.
  `melchizedek-doctor` prints a `chatgpt` line (`DoctorResult.chatgpt`, and
  `credential: 'chatgpt-signin'` on the OpenAI provider path), and `--check`
  fails when serving variables are set beside such a sign-in.
- **Onboarding level 9, `chatgpt-signin`.** `melchizedek-setup` lists ten
  levels: Sign in with ChatGPT is level 9 and detected by `--auto`; the
  unsupported subscription entry is now level 10 (Claude.ai, Gemini CLI, the
  Codex CLI's login) and routes OpenAI to level 9. `ONBOARDING.md` and the
  onboarding skills follow.

### Changed

- **Releases are staged on npm for a maintainer's approval** (ADR 0127).
  The tag-triggered `release.yml` now runs `npm stage publish --provenance`
  through trusted publishing instead of `npm publish`; a maintainer releases
  the staged version with `npx npm@11 stage approve <stage-id>` (2FA). No
  change to the package itself.
- **`melchizedek-doctor --check` fails on an unrecognised `MODEL_GATEWAY`.**
  The doctor already reported a `MODEL_GATEWAY` that names no gateway; `--check`
  now exits 1 on it too (`checkProblems` adds a `gateway:` line naming the
  accepted values, `vercel` and `openrouter`). The value is never echoed, in
  text, `--json` or the check line, since it may be a key pasted into the wrong
  variable. A recognised gateway without `MODEL_GATEWAY_API_KEY`, and unset
  per-grant variables, stay a report, not a failure.
- **Server-side logs name tools, never their arguments.** The turn runner's
  `log` line for a tool call (what `melchizedek-serve`, `melchizedek-mcp` and
  `melchizedek-worker` print) is `→ Tool: <tool> by <agent> — args: <key
  names> (<n> bytes)` instead of the arguments cut to 60 characters. A
  question logs `⏸ <node> asks a question` without its text, a dispatch
  route logs without the classifier's reason (the caller's progress line
  keeps it), and a router fallback reason measures the router's text instead
  of quoting it. The worker logs a job's size, not its title; the image,
  inspect-image and X API tools and the memory service log sizes and ids
  instead of prompts, paths, queries and facts. A consumer that parsed the
  old `→ Tool: name(args)` line reads the tool name before ` by `. Results,
  the ledger, the A2A status updates and `melchizedek-chat`'s own rendering
  are unchanged.

### Fixed

- **Dynamic client registration finds an MCP server that publishes its
  protected-resource metadata only in its 401** (ADR 0124). Discovery now
  sends the MCP server an unauthenticated initialize first and, on a 401,
  reads the Bearer challenge's `resource_metadata` in `WWW-Authenticate`
  (RFC 9728 5.1) before the well-known URLs, which stay the fallback. The URL
  the header names passes the operator's OAuth host allowlist and the SSRF
  guard before any request, as every discovered host does, and is refused by
  name when it does not. A grant that names no `scopes` registers and asks
  with the challenge's `scope`. The header is read by a bounded, linear
  tokenizer; a malformed or oversized one is ignored. Additive in
  `melchizedek-agents/tools/oauthDiscovery`: `parseBearerChallenge`,
  `BearerChallenge`, `MAX_CHALLENGE_HEADER`, and
  `DiscoveredAuthorization.challengeScopes`. An allowlist or SSRF refusal of
  the MCP server itself now names the role `MCP server`.

## 1.2.0 — 2026-10-09

Release 1.2.0 carries pauses and consent further down a turn and gives the
YAML its last v2 keys (ADRs 0117–0123). A delegated subagent may run skill
scripts and ask for OAuth consent; a nested workflow pauses the turn as a
dispatch route or a workflow node; a nested dispatch syndicate routes as it
does at the top; static credentials go only to hosts the operator binds;
`tool_choice:` and `reasoning: xhigh | max` complete the provider-neutral
keys; a background job's checkpoint has a cap, and a durable run resumes
inside a dispatch route. `melchizedek-setup` is the new onboarding command.

### Upgrade first

Read this list before deploying 1.2.0 over 1.1.0.

- **The older spelling's `reasoningEffort: xhigh` and `max` now reach the
  provider** (ADR 0117). Since 1.0.0 they were read by nothing and sent
  nowhere; an agent that still carries one now asks its model for that
  effort (or the model's highest, see Added), and beside a `thinkingConfig`
  that says `high` the word wins. Such an agent thinks harder and costs
  more. Remove the word to keep the old behaviour.
- **`ReasoningLevel` (`melchizedek-agents/models/contract`) gains `xhigh`
  and `max`**, and `REASONING_BUDGETS` gains both keys (16,384 each,
  `high`'s budget). An exhaustive `Record<ReasoningLevel, …>` or a `switch`
  over the levels no longer type-checks without them (ADR 0117).
- **A nested dispatch syndicate answers with its route's text, not its
  classifier's JSON** (ADR 0120). A `yaml_reference` to a plan-dispatch
  syndicate used to compile to its classifier alone, so its caller got the
  routing verdict and its routes never ran; a prompt or parser that relied
  on that verdict sees the specialist's answer now. A gate or skill scripts
  on one of its routes is no longer a load error. `compileSubagentSpec`
  refuses a reference to a dispatch syndicate by name: compile it with
  `compileEntrySpec`.
- **Child session keys for routes and nodes carry their kind and the agent
  path** (ADR 0119, ADR 0120). A nested syndicate or nested workflow run as
  a dispatch route is filed under `<app>/route:<route>`, and as a workflow
  node under `<walk's app>/node:<node>` (`app/route:Writer/node:Inner` two
  levels down), no longer under the entry's name alone, so it no longer
  shares a row with a same-named entry of another syndicate, and neither
  can share a key with a delegated subagent's (`<app>/<caller>/<subagent>`,
  unchanged). A session 1.1.0 stored under the entry's name, or under
  `<app>/<entry>`, is still continued when the entry ran in that
  conversation before; nothing stored is rewritten. Code that read the
  walk's events at `{ appName: '<entry>' }` or `<app>/<entry>` reads them
  at the kind key now.
- **`melchizedek-doctor --check` exits 1 on a grant whose hosts the OAuth
  host allowlist refuses.** The doctor already printed each such grant
  (`✗ … is not one of them`, `MELCHIZEDEK_OAUTH_HOSTS`, ADR 0114) and still
  exited 0; a CI step that runs `--check` against a served syndicate now
  fails on it. A blocked syndicate, a runtime problem and the OAuth and
  credential setup's problems fail it as before.

### Added

- **Skill scripts on a delegated subagent.** `skills.scripts: local` is no
  longer a load error on a delegated subagent (or a nested delegate
  syndicate's): a `run_skill_script` call there pauses the turn
  `input-required` with `approval.path`, and the decision runs or refuses the
  script in the subagent before its caller continues. An agent a map node
  runs still may not carry scripts (ADR 0118).
- **OAuth consent inside a delegated subagent.** A subagent's
  `authorization_code` tool (an `mcp_auth` or OpenAPI `auth.oauth2` grant)
  now asks for a missing grant instead of answering `not_connected`: the turn
  ends `input-required` with `consent`, whose new optional `path` names the
  agents from the turn's own down to the one that asked (`PendingConsent.path`;
  the A2A `consent_request` data part carries `path` too). The callback stores
  the grant under the conversation's app, and the next message resumes the
  subagent's call. The host allowlist's checks are unchanged. The
  systems_operator template's comment says authorization_code works on its
  Systems subagent (ADR 0118).
- **Nested dispatch syndicates route as at the top**
  ([ADR 0120](./wiki/decisions/0120-nested-dispatch-syndicates-route-as-at-the-top.md)).
  A `yaml_reference` to a plan-dispatch syndicate runs as a turn of its own
  on its own conversation, wherever it appears (a delegated subagent, a
  dispatch route, a workflow node): its classifier picks one of its routes
  and the route answers, under the turn's `max_steps`, deadline and cancel.
  Approvals, `ask_user` questions and OAuth consent on its routes, and
  inside a route's own delegation, pause the turn `input-required` with
  the path (`["Boss", "Team", "Ops"]` delegated, `["Team", "Ops"]` as a
  route), over `runSyndicateTurn` and A2A; the answer resumes that route
  without classifying again. Its grants are stored under the root's app.
  As a workflow node it fails on a consent pause. A route carrying the
  entry's own name, a `map` node over one, and a reference cycle below it
  are refused by name before any model call. Surface:
  `melchizedek-agents/compile` gains the `DispatchSpec` type, a
  `{ kind: 'dispatch'; dispatch: DispatchSpec }` variant on `EntrySpec` and
  `SpecTool`, and an optional `WorkflowSpec.dispatches`; `melchizedek-agents/runtime/turnControl`
  gains the optional `TurnControl.nestedDispatch` hook and the
  `NestedDispatchRun` and `NestedDispatchEnd` types. The generated
  `syndicate.schema.json` describes `yaml_reference` accordingly.
- **Static credentials go only to hosts the operator binds** (ADR 0122).
  `MELCHIZEDEK_CREDENTIAL_HOSTS="TRACKER_TOKEN=api.tracker.example.com;…"`,
  or `createA2AApp({ credentialHosts })`, binds each credential variable a
  YAML sends (`bearer_env`, `api_key.env`, `client_secret_env`) to its hosts.
  Unset, nothing changes: `melchizedek-serve` warns at boot and
  `melchizedek-doctor` shows a `credentials` warning naming each unbound
  variable. Set, it is the whole list, checked when a syndicate loads, when
  it compiles and before each send; a refused call sends nothing. New
  modules `melchizedek-agents/tools/credentialHosts` and
  `melchizedek-agents/tools/credentialUses` (through the existing
  `./tools/*` export); `openApiServers` in `tools/openapiTools`;
  `DoctorResult.credentials`; the server's banner gains a `creds` line,
  and `oauthServerSetup` returns `credentialSummary`.
- **`tool_choice:`**, a v2 agent key (ADR 0117): `auto` (the default),
  `none`, `required` (some tool) or `{ name: <tool> }` (that tool). It
  replaces `generateContentConfig.toolConfig.functionCallingConfig`, may not
  sit beside it, and is refused on a `yaml_reference` or `a2a_agent_url`
  subagent. Each provider sends it as before, weakening a forced choice
  where it must (`llm.tool_choice.weakened`).
- **`reasoning: xhigh` and `reasoning: max`** (ADR 0117). They reach the
  models that take them: both as `output_config.effort` on Claude's adaptive
  generations, `max` on Kimi K3 (and `xhigh` rounds up to it, so K3 can be
  sent `max` again), `xhigh` on GPT-5.2 and later and on grok-4.7. Every
  other path sends the model's highest setting (`high`, Gemini's `HIGH`,
  or `high`'s 16,384-token budget on Claude 4.6 and earlier and Gemini 2.x;
  `high` on a gateway for any id) and marks the `llm.request` span
  `llm.reasoning.weakened` with the level asked for. The capability
  matrix states each path: `REASONING_ABOVE_HIGH`
  (`melchizedek-agents/models/capabilities`), rendered under
  `npm run doctor -- --matrix`.
- `melchizedek-agents/models/reasoning` exports `effortCeiling(model)`,
  `effortWord(model, setting, ceiling?)`, `isAboveHigh` and
  `REASONING_ORDER`. `ChatCompletionsAdapter` gains the protected hooks
  `reasoningCeiling(model)` and `effortFor(model, setting)`.
- **A cap on a background job's checkpoint**
  ([ADR 0121](./wiki/decisions/0121-checkpoint-cap-and-dispatch-route-resume.md)).
  A checkpoint above `MELCHIZEDEK_CHECKPOINT_MAX_BYTES` (the worker's
  variable; a positive whole number of bytes of JSON, default 5 MiB) is
  not stored: the job keeps its previous checkpoint, the save still reports
  whether the claim holds (a cancel still stops the run), and one log line
  names the job id and the sizes. New in `melchizedek-agents/tools/taskTools`:
  `TaskBackendOptions` (`checkpointMaxBytes`, `log`), `fileTaskBackendWith`,
  `checkpointJson`, `checkpointMaxBytesSetting`, `DEFAULT_CHECKPOINT_MAX_BYTES`
  and `CHECKPOINT_MAX_BYTES_ENV`; `PostgresStorageOptions.taskQueue` passes
  the options to the Postgres queue. The file store's checkpoint sidecar is
  written compact; one written by 1.1.0 still reads.
- **`melchizedek-setup`, the onboarding command** (new bin; `npm run setup`
  in a clone). A menu of nine authentication levels (no key / local
  Ollama, one provider's key, several, a gateway key, Vertex AI / Bedrock /
  Azure credentials, per-caller keys when serving, caller identities
  through `A2A_AUTH`, OAuth tool grants, and subscription sign-ins), each
  with a startup guide: the variables to set (names and shapes only), the
  doctor check, the shipped templates and examples that run there, and the
  first commands. `--auto` reads the doctor's result and prints the guide
  for the highest level it detects, never a value; `--level <id|n>` prints
  one guide; `--write-env` creates `.env` from `.env.example` with the
  level's names blank, never over an existing file and only when git
  ignores `.env` (ADR 0123).
- **`ONBOARDING.md`** ships in the package: the same guides, generated from
  the same code (`npm run setup -- --markdown`).
- **Five onboarding skills** in `skills/`: `melchizedek-onboard` (triage:
  "what do you have?") and `melchizedek-onboard-local`, `-keys`, `-cloud`
  and `-serve`. `npx melchizedek-skills install` puts them in
  `.claude/skills/` and `.agents/skills/` with the rest of the suite.
- **`melchizedek-skills install --agents-md`** also writes a pointer to the
  skills into the project's `AGENTS.md` (created when absent; only the
  block between its markers is ever rewritten).
- **The doctor's `serving` line.** When any A2A identity or billing variable
  is set, `npm run doctor` prints the `A2A_AUTH` mode, `A2A_KEY_MODE`,
  which serving variables are set and what the server would refuse to start
  on, by name. `--json` gains `providers` (the providers line as data) and
  `serving`.
- **`ToolCredentialError.allowlist`** (`melchizedek-agents/tools/auth`,
  with the `HostAllowlist` type): on a `host_refused` error, `'oauth'` when
  the OAuth host allowlist refused a token's host (ADR 0114) and
  `'credential'` when the credential host allowlist refused a client
  secret's (ADR 0122). The constructor takes it as an optional third
  argument.

### Changed

- **A nested workflow run as a dispatch route or a workflow node pauses the
  turn** ([ADR 0119](./wiki/decisions/0119-workflow-routes-and-nodes-pause-the-turn.md)).
  Its `ask_user` nodes and gated agent nodes (`require_approval`, skill
  scripts) are no longer a load error there: the turn ends `input-required`
  with `result.input` or `result.approval`, whose `path` runs from the route
  or node down to the node that asked (`["Writer", "Send"]`, and further
  down through a node that is itself a nested workflow), over
  `runSyndicateTurn` and A2A. The next message answers it: a decision, or a
  plain-text reply to the question, resumes a paused route without running
  the classifier (`route.decidedBy` `approval` or `answer`); any other
  message while an approval waits repeats the request and runs nothing. A
  workflow node resumes inside the caller's walk. The conversation of a
  paused route ends on the route's pause record (no content, the walk's
  open interrupt ids in `longRunningToolIds`) in place of its answer.
- `compileEntrySpec` and `compileWorkflowSpec` still accept their
  `delegated` argument; it no longer changes what compiles.
- **`melchizedek-codemod` converts the rest of `generateContentConfig`**
  (ADR 0117): `toolConfig` becomes `tool_choice:` (mode `ANY` with several
  allowed names becomes `required`, which is what the engine already sent,
  with a note), `reasoningEffort: xhigh | max` becomes `reasoning:`, and
  `thinkingConfig.includeThoughts` is dropped whatever its value: nothing
  reads it, and the Gemini adapter asks for the thought trace whenever
  reasoning is not `none` (a `true` gets a note). Only `toolConfig` mode
  `VALIDATED` and `thinkingBudget: -1` stay, with a note.
- **The council example's Moderator consults both subagents in one step**
  (`config/agents/examples/council.yaml`). Its instruction asks for the
  Advocate and the Skeptic together, both function calls in one response,
  each given the user's full claim verbatim, so the two run at once under
  `max_concurrency` (ADR 0116). Its role, its three-part verdict and its
  guardrails are unchanged; the YAML keeps its v2 keys. A project that
  copied the example keeps the old prompt until it copies it again.
- The header comments of `examples/critic.yaml`, `examples/image_production.yaml`
  and `templates/intake_extractor.yaml` say that a schema on a leaf is
  their choice, not a rule: an orchestrator that delegates may hold one
  (ADR 0109). Comments only; the agents are unchanged.

### Fixed

- **A durable dispatch run resumes inside its agent route** (ADR 0121). A
  background job killed mid-step inside a plan-dispatch route used to start
  over (its checkpoint was set aside); it now resumes from its checkpoint,
  classifying again and storing what an uninterrupted run stores. A nested
  dispatch syndicate's route resumes the same way, and checkpoints 1.1.0
  saved inside a route restore.
- **An unrecognised `MODEL_GATEWAY` is never echoed.** The doctor (its
  `gateway` line and `--json`), `gatewayProblem()` and the boot log said
  the value back, which may be a key pasted into the wrong variable. They
  now say `MODEL_GATEWAY is set to an unrecognised value (not shown)` and
  name the accepted values (`vercel`, `openrouter`).
- **A `host_refused` refusal names the allowlist that refused.** A client
  secret refused by the credential host allowlist was reported as the OAuth
  host allowlist's refusal. The message now names
  `MELCHIZEDEK_OAUTH_HOSTS` for a token's host and
  `MELCHIZEDEK_CREDENTIAL_HOSTS` for a client secret's.

### Not supported, on purpose

- ChatGPT / Codex, Claude.ai and Gemini CLI subscription sign-ins are not a
  way to fund the engine, and nothing reads their tokens. The setup menu's
  level 9 says so and routes to each vendor's API key or cloud platform.

## 1.1.0 — 2026-10-09

Release 1.1.0 closes workstream 6 of the ADK-independence plan (ADRs
0109–0116): the first features built on the engine's own loop. An
orchestrator can delegate and answer in its own JSON schema; a pause inside
a delegated subagent or a nested syndicate reaches the turn; tools can hold
OAuth grants declared in YAML, sent only to hosts the operator binds;
background jobs checkpoint and resume, and cancel works across replicas; a
step's subagent calls run at once; and the YAML gains provider-neutral v2
keys, with a codemod. Two fixes: `trace: false` now records nothing, and
MCP settings on an orchestrator are honoured.

### Upgrade

Read this list before deploying 1.1.0.

1. **Apply migration `0014_durable_runs` before you deploy**
   (`db/migrations/0014_durable_runs.sql`, through `npx melchizedek-db
   apply`) on any server or worker that uses `DATABASE_URL`. Every save
   of the Postgres task stores now writes the new columns
   (`adk_a2a_tasks.cancel_requested_at`, `melchizedek_tasks.checkpoint`),
   so without the migration every Postgres task-store save fails. The A2A
   server refuses to start against a database behind 0014 unless
   `ALLOW_SCHEMA_MISMATCH=true` is set, and with that override its saves
   fail. The migration adds nullable columns only and is safe to re-run.
2. **New OAuth environment variables** for `melchizedek-serve`, needed
   only when a served syndicate declares an `oauth2` grant:
   `MELCHIZEDEK_OAUTH_HOSTS` (which hosts each provider's tokens may go to),
   `OAUTH_REDIRECT_URI` (the consent callback: https, or http on a loopback
   host) and `OAUTH_CALLBACK_IDENTITY` (`required`, the default, or
   `state`). `MELCHIZEDEK_CREDENTIAL_KEY` keys the credential store.
3. **`authorization_code` grants are refused until an allowlist is set.**
   With no `MELCHIZEDEK_OAUTH_HOSTS` (or `createA2AApp({ oauthHosts })`), a
   syndicate holding an `authorization_code` grant is refused when served;
   `client_credentials` grants are allowed.
4. **`max_concurrency` now runs a step's subagent calls at once**, at most
   four by default. Set `max_concurrency: 1` at the root of a delegate
   syndicate to restore the old one-after-another order.
5. **YAML v2 keys.** `sampling:`, `output:` and `model_overrides:` replace
   `generateContentConfig` and `outputSchema`. The old spellings are
   deprecated, not removed: a v1 file loads and behaves as before, with one
   deprecation line per file per process. `npx melchizedek-codemod
   [--check] <file|dir>…` rewrites v1 files to v2.
6. **`trace: false` now records nothing.** A turn run with
   `runSyndicateTurn({ trace: false })` writes no telemetry row and exports
   no span. If you relied on its agent, model or tool spans, trace the turn.
7. **Child sessions are keyed by agent path.** A delegated subagent's
   session is filed under `<app>/<caller>/<subagent>`; conversations stored
   under the old key still resume. Code that reads a subagent's session by
   its name alone reads the path instead.
8. **The capability matrix has a new member, `structured_output_with_tools`.**
   Code that builds a `Record<Capability, …>` must add it.
9. **An A2A task cancelled while waiting for the turn lock now ends
   `canceled`**, not `rejected`.

### Breaking — read before upgrading

- **Breaking: migration 0014 is required** on a Postgres deployment
  (Upgrade item 1).
- **Breaking: `Capability`, `CAPABILITIES` and `CAPABILITY_MATRIX`
  (`melchizedek-agents/models/capabilities`) gain
  `structured_output_with_tools`**, so an exhaustive
  `Record<Capability, …>` no longer type-checks without it.
- **Breaking: a step's calls to subagents run concurrently by default**
  (ADR 0116). See Changed; `max_concurrency: 1` keeps the old order.
- **Breaking: a delegated subagent's own session is filed under its agent
  path** (ADR 0111). See Changed; stored conversations still resume.
- **Breaking: `runSyndicateTurn({ trace: false })` records nothing**: no
  span of any kind, no ledger row, no export. See Fixed.
- **Breaking: an A2A task cancelled while it waits for its conversation's
  turn lock ends `canceled`**, not `rejected` (ADR 0113).

### Added

- **An orchestrator that delegates can answer in its own `outputSchema`**
  (ADR 0109). An agent holding an `outputSchema` beside subagents or tools
  calls them first, then ends its turn on one JSON object matching the
  schema; no relay leaf or `dispatch:` block is needed (plan-dispatch stays
  available). On Claude from Opus 4.8, Sonnet 5 and Haiku 5.5, on every
  OpenAI id, and on Gemini 2 and later through Vertex AI, the schema now
  travels in the provider's own structured-output field in the same request
  as the tools (`output_config.format`, `text.format`, `responseJsonSchema`)
  instead of as a `set_model_response` tool, on the agent's `fallback_model`
  too; every other path keeps `set_model_response`.
- **The capability matrix gains `structured_output_with_tools`**
  (`melchizedek-agents/models/capabilities`): supported on Anthropic and
  OpenAI (and Gemini on Vertex AI), degraded (`set_model_response`) on the
  Gemini API, xAI, Moonshot, Ollama and the gateway. `npm run doctor` names
  it as a gap for an agent with a schema beside tools on a degraded path.
  `outputSchemaBesideTools(model)` says whether a model's path takes both.
- **New starter-pack example `config/agents/examples/structured_critic.yaml`**
  (`npm run syndicate:structured-critic`): the critic as one agent, an
  orchestrator on `claude-opus-5-5` that asks a Drafter on
  `claude-haiku-5-5` for a draft and grades it in its own `output.schema`.
  It needs only `ANTHROPIC_API_KEY`.
- **A pause inside a delegated subagent reaches the turn** (WS6-2a,
  [ADR 0110](./wiki/decisions/0110-pauses-inside-delegated-subagents-reach-the-turn.md)).
  `require_approval` and `ask_user` are allowed on a delegated subagent, and
  gates inside a nested delegate syndicate (`yaml_reference`) no longer fail
  to load. The turn ends `input-required` with the request or question; the
  decision or answer goes back down to the subagent, which finishes before
  its caller continues. Before, a gate there was a load error and a pause
  answered the call with an empty text.
- `PendingApproval.path` and `PendingInput.path` (optional): the agents from
  the turn's own agent down to the one that asked, set only for a pause
  inside a delegated subagent. The A2A `approval_request` and
  `input_request` data parts carry `path` beside their fields when it is set.
- **Pauses inside nested syndicates reach the turn** (WS6-2b,
  [ADR 0111](./wiki/decisions/0111-pauses-inside-nested-syndicates.md)). An
  approval request or `ask_user` question raised inside a `yaml_reference`
  subagent ends the turn `input-required` with the agent path, over
  `runSyndicateTurn` and A2A, and the answer resumes it. A nested dispatch
  syndicate may gate its classifier (a gate on one of its routes, which never
  run nested, is refused by name). A nested workflow delegated to as a
  subagent may hold `ask_user` nodes and gated agent nodes; the path ends at
  the node. As a dispatch route or a workflow node, a nested workflow's
  pauses stay refused, with a message that says so.
- **OAuth grants in YAML (`auth: { oauth2 }`, `mcp_auth: { oauth2 }`;
  ADR 0112).** An `openapi:` entry's `auth` takes a third form, `oauth2`,
  and an agent with `mcp_server_url` may declare `mcp_auth: { oauth2 }`.
  The block names a `provider`, a `grant` (`authorization_code` or
  `client_credentials`), `authorization_url`, `token_url`, `client_id` or
  `client_id_env`, `client_secret_env` and `scopes`; secrets are
  environment variable names, never values, under the same rule as
  `bearer_env`. `authorization_code` sends the run's user's own token
  (`ctx.accessToken`, so the consent pause asks a user who has not granted
  it); `client_credentials` sends the server's own token from the token
  endpoint, held in memory until shortly before it expires. A token goes
  only over https (or http to a loopback host). An authorization-code MCP
  server needs `mcp_tools` and runs each user on their own connection.
  `npm run doctor` lists every tool that needs a grant. New module
  `melchizedek-agents/tools/oauthTools` (`oauthClientsFor`, which builds
  `oauthConsent({ providers })` from the YAML, `oauthRefreshProviders`,
  which gives `credentialStore({ providers })` the matching refresh hooks,
  `clientCredentialsGrant`, `oauthTokenSource`, `tokenTransportProblem`)
  and `melchizedek-agents/tools/credentialEnv` (`credentialEnvProblem`,
  still exported from `tools/openapiTools`), both under the existing
  `./tools/*` export. `OAuthTokenSource` takes the call's destination
  (`(ctx, destination)`), and `oauthTokenSource` accepts several servers.
  `ToolCredentialError` gains the codes `unavailable` and `grant_failed`,
  and `createMcpTools` / `loadMcpTools` an optional second argument. The
  systems_operator template carries a commented `mcp_auth` block.
- **The OAuth host allowlist (`MELCHIZEDEK_OAUTH_HOSTS`,
  `createA2AApp({ oauthHosts })`; ADR 0114).** The operator binds each
  provider to the hosts its tokens and client secret may be sent to
  (`provider=host,host;…`; `*.domain` for subdomains). With none, an
  `authorization_code` grant is refused and `client_credentials` allowed;
  with one, every grant's provider must be listed and its server, token
  endpoint and authorization endpoint must be that provider's hosts. A
  syndicate that breaks it is refused when served, when compiled and at
  each call (`ToolCredentialError` code `host_refused`). New module
  `melchizedek-agents/tools/oauthHosts` (`parseOAuthHosts`,
  `checkOAuthHosts`, `setOAuthHosts`, `oauthHosts`, `hostAllowed`,
  `oauthHostProblem`) under the existing `./tools/*` export;
  `tools/oauthTools` gains `oauthGrantHostProblems`, `oauthCallProblem`,
  `syndicateOAuthGrants` and `syndicateOAuthHostProblems`, and
  `oauthClientsFor` an `allowlist` option.
- **`melchizedek-serve` wires tool credentials and the consent step**
  from `MELCHIZEDEK_CREDENTIAL_KEY` (rows in Postgres with `DATABASE_URL`,
  else process memory), `OAUTH_REDIRECT_URI`, `OAUTH_CALLBACK_IDENTITY`
  (`required`, the default, or `state`) and `MELCHIZEDEK_OAUTH_HOSTS`, with
  the consent clients and refresh hooks built from the served syndicate
  files. `melchizedek-agents/server` exports `serverOAuth` and
  `servedFileSyndicates`. `npm run doctor` prints an `oauth` line (which
  variables are set, and each problem by name) and each grant's host
  refusals; `--check` fails on an OAuth problem.
- **Durable long-running runs** (WS6-5, ADR 0113):
  - **The worker resumes a job instead of starting over.**
    `melchizedek-worker` checkpoints each job's sessions beside the job at
    every step boundary (Postgres: the `checkpoint` column; the JSON store:
    `<store>.checkpoints.json`). A job claimed again after its worker
    stopped resumes from its last checkpoint. A dispatch syndicate
    checkpointed inside an agent route starts over, and its classifier runs
    again.
  - **SIGTERM re-queues the job in hand** with its checkpoint, so the next
    worker finishes it. Before, the job was recorded as failed.
  - **A running background job can be cancelled.** `task_update` with
    `status: cancelled` now accepts a running job. The worker stops at its
    next lease renewal or checkpoint save and writes no result.
  - **A2A cancel works across replicas**
    (`melchizedek-agents/storage/postgres`): a `tasks/cancel` that reaches a
    replica not running the task answers `canceled` and records the
    request; the replica holding the task's lease aborts the run on its
    lease heartbeat; the stored task stays `canceled`; the reaper keeps a
    cancel that was already reported. New:
    `PostgresTaskStore.requestCancel(taskId, context)`, the optional
    `leases.cancelRequested` on `postgresStorage()`, and the optional
    `storage.leases.cancelRequested` option of `createA2AApp`.
  - **`TaskBackend` (`melchizedek-agents/tools/taskTools`), additive only:**
    new optional members `saveCheckpoint` and `loadCheckpoint`; `renew` may
    resolve `false` when the claim is gone; new export `taskCheckpointPath`.
    A backend you wrote yourself still type-checks. It just does not
    checkpoint.
- **YAML schema v2: provider-neutral keys** (WS6-4, ADR 0115).
  `sampling: { temperature, top_p, max_output_tokens, stop }`,
  `output: { schema, mime }` (`application/json` or `text/plain`) and
  `reasoning:` (ADR 0047) replace `generateContentConfig` and
  `outputSchema`. `model_overrides.<provider>` (`gemini`, `anthropic`,
  `openai`, `xai`, `moonshot`, `ollama`) gives one provider its own
  `instruction` or an `instruction_append`, applied for the provider the
  agent's model routes to.
- **New bin `melchizedek-codemod [--check] <file|dir>…`** rewrites v1 YAML
  into v2, keeping comments and layout; idempotent; `--check` exits
  non-zero when a file would change. A registry row is migrated by running
  it on the file it was published from and republishing.
- **`LoadSyndicateOptions.onWarning`** receives the v1 deprecation line
  (default `console.warn`). The agent YAML types (`AgentYamlConfig`,
  `SubagentYamlConfig`) gain `sampling`, `output` and `model_overrides`.
- **`max_concurrency`**, a new optional root key of a delegate syndicate:
  a positive integer up to 32, default 4 (ADR 0116). See Changed.
- **`turnUntraced()`** (`melchizedek-agents/runtime/turnControl`) says
  whether the running code belongs to a turn that opted out of tracing;
  `createTurnControl` takes `untraced`, and `TurnControl` carries it.
  **`startEngineSpan(tracerName, name, options?)`**
  (`melchizedek-agents/observability/tracer`) starts a span the way the
  engine does: a non-recording one, without starting the tracer, inside an
  untraced turn.
- Engine internals with no exports map entry: `delegatedPauses`,
  `openCalls`, `resumedDelegations` in `lib/runtime/native/interrupts.ts`;
  `resumeSubagent`, `SubagentPause`, `resumeWorkflowSubagent`,
  `childAppName`, `legacyChild` in `lib/runtime/native/delegate.ts`;
  `runDurableTurn`, `checkpointingSessions` in
  `lib/runtime/native/checkpoint.ts` (the worker's runner).

### Changed

- **A step's calls to subagents run at once** (ADR 0116). When an
  orchestrator's model calls several subagents in one step (the council's
  Advocate and Skeptic, say), they now run concurrently instead of one after
  another, at most `max_concurrency` at a time (default 4).
  `max_concurrency: 1` keeps the old order. Two calls to the same subagent
  in one step still run one after the other on its one session. The stored
  responses stay in call order whatever order the subagents finish in, so
  stored history does not change; a pause, a cancel, `max_steps` and durable
  checkpoints keep their rules. The key is refused beside `workflow:` (use
  `workflow.max_concurrency`) and `dispatch:`. Other tool calls are
  unchanged.
- **A delegated subagent's own session is filed under its agent path**
  (WS6-2b, ADR 0111): `<app>/<caller>/<subagent>`, and below a nested
  syndicate `<app>/<caller>/<subagent>/<inner>`, instead of the subagent's
  name alone, so two syndicates with a same-named subagent on one
  conversation no longer share it. A conversation stored before keeps its
  subagents' sessions under the old key: they are still read, continued and
  resumed. Code that read a subagent's session directly by its name reads
  the path instead. The stored events do not change.
- **`generateContentConfig` and `outputSchema` are deprecated, not
  removed** (ADR 0115). A v1 file loads and behaves exactly as before; each
  load that finds them prints one line, once per file or registry id per
  process, naming the key paths (never their values). A v2 key beside its
  v1 spelling on one agent (`sampling.temperature` with
  `generateContentConfig.temperature`, `output.schema` with
  `outputSchema`, …) is a load error. `toolConfig` and the effort words
  `xhigh` and `max` have no v2 key yet and stay readable there.
  `syndicate.schema.json` marks both keys `deprecated`. The loader (and
  `validateSyndicateConfig`) returns the engine form: `sampling` and
  `output` arrive folded into `generateContentConfig` and `outputSchema`.
- **Every shipped example, template, the annotated `syndicateSchema.yaml`
  and the author skill's `minimal.yaml` are in the v2 spelling.** Copies of
  them keep working either way. The `ares` example's search agent now says
  `reasoning: none` (`thinkingLevel: MINIMAL` on Gemini 3) where it said
  `thinkingBudget: 0`.
- **An A2A task cancelled during the turn-lock wait** now ends `canceled`,
  not `rejected` (ADR 0113).
- **An OpenAPI `auth` that sets two forms** now reads "exactly one of
  bearer_env, api_key or oauth2" (was "exactly one of bearer_env or
  api_key").
- **The authoring skill (`skills/melchizedek-author`) allows an
  `output: { schema }` on an orchestrator that delegates** when the answer
  is the orchestrator's own structured judgment (ADR 0109), and points at
  `structured_critic.yaml`; a schema on a leaf stays the choice when the
  user should receive a specialist's answer.

### Fixed

- **`runSyndicateTurn({ trace: false })` records nothing.** It used to drop
  only the turn's root span: the agent, model-step, `llm.request` and tool
  spans still started the global tracer, so with `TELEMETRY_SUPABASE=true`
  an untraced turn still wrote `adk_telemetry` rows (and could write
  `adk_payloads` rows), and with `OTEL_EXPORTER_OTLP_ENDPOINT` set it still
  exported. Now a turn with `trace: false` opens no span of any kind, sends
  nothing to the ledger, the console exporter, `onSpanEnd` listeners or an
  OTLP endpoint, and does not start the tracer. Its step budget and its
  `usage` are unchanged. The default (traced) is unchanged, and the A2A
  server and the chat bin trace as before.
- **`mcp_server_url` and `mcp_tools` on the orchestrator are honoured.**
  The schema accepted them there, but only subagents read them, so a
  one-agent syndicate with an MCP server on its orchestrator got no MCP
  tools and no warning. The orchestrator now resolves them as a subagent
  does (narrowed by `mcp_tools`, gateable by its `require_approval`). On a
  plan-dispatch syndicate the orchestrator is the classifier, and an MCP
  server declared there is now dialled at compile time.

## 1.0.3 — 2026-10-09

Dependency updates and one packaging fix. No export, bin, YAML key or
adapter behaviour changes; no source file under `lib/` changes.

### Fixed

- **`config/agents/syndicate.schema.json` ships in the package.** The
  shipped `config/agents/syndicateSchema.yaml` names it in its
  `yaml-language-server` modeline, and `melchizedek-init` locates the
  package root by it; it was missing from `files`, so editors could not
  resolve the schema and, in an installed package, `melchizedek-init`
  stopped with "config/agents/ not found next to this package".
  `tests/packageSurface.test.ts` now checks that `files` ships it and
  every shipped modeline's target.

### Changed — dependencies

- `@anthropic-ai/sdk` ^0.129.0 → ^0.131.0. Additive (Admin and Managed
  Agents endpoints). The SDK now marks `claude-sonnet-4-5` and
  `claude-sonnet-4-5-20250929` deprecated (end of life 2026-11-30) and
  logs a `console.warn` when a request names them; no shipped syndicate
  uses either id.
- `openai` ^7.23.0 → ^7.28.0. Additive (Agents, Realtime, Responses
  WebSocket features). The client now keeps a base URL's query string
  when joining endpoints; this reaches the GPT adapter only when
  an `OPENAI_BASE_URL` carries a query (the Azure and xAI base URLs carry none;
  the Kimi, Ollama and gateway adapters do not use the SDK).
- `@modelcontextprotocol/sdk` ^1.29.0 → ^1.32.1 (lock 1.31.0 → 1.32.1).
  The SDK's HTTP client transports now follow redirects only within the
  endpoint's origin unless `redirectPolicy: 'follow'` is set. The MCP
  client's own fetch (`mcpFetch`, `lib/net/redirects.ts`) already follows
  every hop itself under `MCP_REDIRECTS`, so the SDK sees the final
  response and redirect behaviour is unchanged.
- `@google/genai` 2.25.0 → 2.27.0, still pinned exact. Additive
  (`continuation_token` in GenerateContent and Interactions, new model
  enum values).
- `@types/node` ^22 → ^25 (dev only). `engines.node` stays `>=22.6.0`; the
  source type-checks against both the Node 22 and Node 25 types.
- Dockerfile base image `node:22-slim` → `node:25-slim`, pinned by digest.

## 1.0.2 — 2026-10-09

A test and documentation patch. Nothing a consumer imports, configures or
runs changes behaviour, and no YAML key is added, removed or renamed.

### Fixed

- **`npm test`, and so `npm publish`, pass again from 2026-10-09.** The
  harness-example parity test (`tests/skillHarness.test.ts`) compared a
  native run against a recording made on 2026-10-08, and the
  `{{current_date}}` the example's instruction resolves moved with the
  clock, so from 2026-10-09 the comparison failed. The test now pins
  `current_date` to the recording's date.
- **The SIGTERM test holds under load.** `tests/serverShutdown.test.ts`
  waits up to 30 seconds for the server to start, polls for readiness to
  fail after the signal instead of checking once after a fixed 300 ms,
  and runs with a 3-second delay and a 6-second grace budget, so a busy
  machine no longer fails it on timing.

### Changed

- **Wording only: the shipped files describe the engine, not ADK.** The
  example syndicates' comments (`critic.yaml`, `scribe.yaml`,
  `research.yaml`, `image_production.yaml`, `librarian.yaml`,
  `weather.yaml`, `pipeline.yaml`), `config/agents/syndicateSchema.yaml`,
  `DOCUMENTATION.md` and the `melchizedek-author` skill no longer describe
  Google ADK as running or enforcing anything; ADK appears only as history
  or as the origin of a key's spelling. The rule that an `outputSchema`
  belongs on a leaf is stated as what it is: the engine accepts the schema
  on an agent that delegates, and that agent then answers with the JSON
  instead of relaying a subagent's answer. The same wording reaches the
  schema descriptions in `lib/syndicateSchema.ts` and the generated
  `config/agents/syndicate.schema.json` (`outputSchema`, the root agent,
  the workflow `retry` defaults, `retries`), and the reserved-name message
  for an agent called `user`. No key, default or behaviour changes;
  `thinkingBudget` and the other older spellings are still accepted.

## 1.0.1 — 2026-10-08

### Fixed

- **The published package carries only this release's build.** `npm run
  build` (which `npm pack` and `npm publish` run) now empties `dist/`
  before compiling. 1.0.0 was packed from a checkout whose `dist/` still
  held files from older builds, so its tarball carried 40 stale modules the
  1.0.0 source no longer has (among them `models/adkShim`, the ADK
  `*Llm` classes, `models/tracedGemini`, `models/fallback`,
  `tools/adkTool`, `tools/webSearchTool`, `runtime/adkSessionBridge`).
  The `./models/*` and `./tools/*` export patterns made them importable,
  and they load `@google/adk`, which 1.0.0 removed. Everything 1.0.0
  documents was built from its own source; only those extra files were
  wrong. Use 1.0.1; 1.0.0 is deprecated.

## 1.0.0 — 2026-10-08

Release 1.0.0: Google ADK is gone (ADR 0107). Every turn runs on the
engine's own agent loop and workflow scheduler, which have been the default
since 0.20.0; the ADK runtime, the ADK peer dependency and everything that
existed only for them are removed. What a conversation stores does not
change: sessions written by ADK, or by 0.x on either runtime, resume.

### Breaking — read before upgrading

- **Breaking: the ADK runtime is removed.** `native` is the only runtime.
  `MELCHIZEDEK_RUNTIME=adk` is a startup error: `createA2AApp` (the A2A
  server), `melchizedek-chat` and `melchizedek-worker` throw the new
  `RuntimeRemovedError`, which names 1.0.0 and the fix, and
  `runSyndicateTurn` throws it for `runtime: 'adk'` before the session is
  touched. `melchizedek-doctor` reports it as a problem (`--check` fails).
  `MELCHIZEDEK_RUNTIME=native` is still accepted and changes nothing.
  `RuntimeName` is `'native'`; `RUNTIMES` is `['native']`.
- **Breaking: `@google/adk` is no longer used.** It is gone from
  `peerDependencies`, `peerDependenciesMeta` and `devDependencies`, and
  nothing in the package loads it: uninstall it. The package has no
  top-level `await` any more, so it loads from CommonJS through `require()`
  again (Node's `require(esm)`: on by default from Node 22.12, behind
  `--experimental-require-module` on 22.6–22.11). `@google/genai` stays a
  dependency, used only by the Gemini adapter, the image tools and memory
  embeddings.
- **Breaking: `runSyndicateTurn` takes the engine's session and memory
  interfaces.** `sessionService` is a `SessionService`
  (`lib/runtime/sessions.ts`: `create`, `get`, `list`, `delete`, `append`)
  and `memoryService` a `MemoryService` (`lib/runtime/memoryService.ts`:
  `ingest`, `search`), no longer ADK's `BaseSessionService` and
  `BaseMemoryService`. The parameter names, the option keys and the result
  are unchanged. `ingestTurnMemory` takes the same two interfaces and calls
  `memoryService.ingest`. `TurnEvents.onEvent` receives a `TurnEvent` (the
  JSON ADK's `Event` carried). `transformAgent` transformed ADK agents: any
  value is refused with `UnsupportedOnRuntimeError` before the session is
  touched.
- **Breaking: the stores and the memory service lose their ADK methods.**
  `InProcessSessionService`, `PostgresSessionService`,
  `SupabaseSessionService` and `ProjectedSessionService` are the engine's
  `SessionService` only: `createSession`, `getSession`, `listSessions`,
  `deleteSession` and `appendEvent` are gone (use `create`, `get`, `list`,
  `delete`, `append(session, event)`). `ProjectedSessionService` takes an
  engine store. `SupabaseVectorMemoryService` drops `addSessionToMemory`
  and `searchMemory` (use `ingest(session, { extractionRules,
  extractionModel })` and `search`); `namespacedMemoryService` pins `search`
  and `ingest`. The A2A app's `storage.sessionService` and
  `storage.memoryService` take the engine's interfaces. The stored rows are
  unchanged.
- **Breaking: `GEMINI_ADAPTER=adk` is an error.** Every Gemini id runs on
  the engine's `GeminiAdapter`. `GEMINI_ADAPTER=engine` (or
  `{ gemini: 'engine' }`) is accepted and changes nothing; `adk` throws an
  error naming 1.0.0. `GeminiAdapterChoice` is `'engine'`.
- **Breaking: removed exports.** From `melchizedek-agents`:
  `AdkNotInstalledError`, `adkInstalled`, `asAdkSessionService`,
  `asSessionService`, `compileGraph`, `compileSubagent`, `compileWorkflow`,
  `CompiledWorkflow`, `toFunctionTool`, `registerAvailableProviders`,
  `GatewayLlm`. From `melchizedek-agents/runtime`: the same runtime names,
  and `retryPlugins` (self-correction is the loop's own, from `retries:`).
  From `melchizedek-agents/compile`: `compileGraph`, `compileSubagent`,
  `requireApprovalOn`, `requireApprovalOnBaseTool` (gate an own Tool with
  `requireApproval`), and `CompileOptions.nodeConfig`. From
  `melchizedek-agents/models/registry`: `registerAvailableProviders`,
  `GatewayLlm`, `TracedGemini`. These subpaths resolved to deleted files and
  are gone: `melchizedek-agents/models/adkShim`, `models/adkGeminiAdapter`,
  `models/tracedGemini`, `models/claudeLlm`, `models/gptLlm`,
  `models/grokLlm`, `models/kimiLlm`, `models/ollamaLlm`, `models/gatewayLlm`,
  `models/openAiCompatibleLlm`, `models/fallback`, `tools/adkTool`,
  `tools/webSearchTool`, `tools/urlContextTool`, `tools/xSearchTool`,
  `tools/collectionsSearchTool` (the server-side tools are the markers in
  `melchizedek-agents/tools/nativeTools`). `lib/workflow.ts` keeps the
  `workflow:` block's contract; `compileWorkflow`, `assembleWorkflow`,
  `toRetryConfig` and `nodeSettings` are gone. The exports map's paths are
  unchanged.
- **Breaking: tools are the engine's own, and ADK tools are refused.** The
  registry holds the engine's `Tool`, `InstructionTool`, `NativeToolMarker`
  and `Toolset` (`lib/tools/tool.ts`), with no ADK `FunctionTool` around
  them. `webExtractTool`, `generateImageTool`, `inspectImageTool`,
  `xApiSearchTool`, `remoteAgentTool()`, `createMcpTools()` and
  `buildOpenApiTools()` return own `Tool`s (`declaration()`,
  `execute(args, ctx)`). `registerTool` refuses an ADK tool (anything with
  `runAsync`) with an error that names 1.0.0 and `defineTool`, and refuses
  an object that is not a tool. `toFunctionTool`'s replacement: define the
  tool with `defineTool` (a zod schema and `execute(args, ctx)`) and
  register it; a `defineTool` contract is the engine's `Tool`.
  `runWikiAgent` (`melchizedek-agents/wiki/agentRun`) takes `tools: Tool[]`.
- **Breaking: a model resolver returns an id or a `ModelAdapter`.**
  `CompileOptions.resolveModel` returns `string | ModelAdapter | undefined`
  (`melchizedek-agents/model`), and the registry's `resolveModel` returns
  the engine's `ModelAdapter`, with the same BYOK scoping. A resolver that
  returns an ADK model class is refused with `UnsupportedOnRuntimeError`
  before any model call. `registerAvailableProviders` is replaced by
  `logProviderStatuses(log?)`, which returns and logs the provider statuses
  and registers nothing: a model id resolves when an agent first calls it.
  `modelExtractor`'s `resolve` seam returns a `ModelAdapter`.
- **Breaking: a resolver's plain `{ model, apiKey }` object is refused.**
  Anything `resolveModel` returns that is neither a model id string, a
  `ModelAdapter` (an object with `generate()` and a string `model`) nor
  `undefined` is refused with `UnsupportedOnRuntimeError` when the agent is
  compiled, before any model call; the message names 1.0.0 and the type of
  what came back, never its contents. Before, the engine passed such an
  object over and resolved the agent's YAML id on the environment's key, so a
  BYOK caller ran on the operator's key. A BYOK resolver returns an adapter,
  for example `new ClaudeAdapter({ model, apiKey })` from
  `melchizedek-agents/model`.
- **Breaking: an ADK tool is refused everywhere.** An object with
  `runAsync` is refused with an error naming 1.0.0 and `defineTool` wherever
  it arrives: `registerTool`, a compiled agent's tool list, a workflow tool
  node, a Toolset's `getTools()` and `extraTools` on a model request. Before,
  the last two skipped it silently.
- **Breaking: `createA2AApp` stops on `GEMINI_ADAPTER=adk`** at startup with
  the 1.0.0 error, as it does on `MELCHIZEDEK_RUNTIME=adk`, instead of
  failing at the first Gemini call.
- **Breaking: dead model and tool exports removed.**
  `melchizedek-agents/models/errorResponse` drops `providerErrorResponse` and
  `isRetryableErrorResponse` (use `withRetryVerdict(response,
  errorDecision(err))` and read `customMetadata['error.retryable']`);
  `models/schemaNormalize` drops `toolDeclarationFor` (use
  `contractToolDeclaration`); `models/claudeAdapter` drops
  `ClaudeModelRequest` and its `claudeReasoning`; `models/chatCompletionsAdapter`
  drops `ChatCompletionsRequest` and `OlderSpelling` (adapters take
  `ModelRequest`). `melchizedek-agents/tools/toolContract` drops
  `toolCallContextFrom`, and `melchizedek-agents/tools/tool` drops
  `OWN_TOOL`; `toolOf`, `instructionToolOf` and `toolsetOf` no longer look
  inside a wrapper. `nativeToolOf` recognises only the engine's own marker.
  Kimi K3 no longer sends `reasoning_effort: max`, which had no contract
  level and was reachable only through the removed older spelling.
- **Breaking: the doctor's runtime report has no `adk` field.**
  `runtimeReport()` returns the runtime and its source, or the problem.

### Migration

1. `npm uninstall @google/adk`, and unset `MELCHIZEDEK_RUNTIME=adk` and
   `GEMINI_ADAPTER=adk` wherever they are set.
2. Replace `new InMemorySessionService()` and
   `asAdkSessionService(new InProcessSessionService())` with
   `new InProcessSessionService()` (or your Postgres or Supabase store), and
   call `create` / `get` / `append(session, event)` where you called
   `createSession` / `getSession` / `appendEvent`.
3. Replace a custom `BaseMemoryService` with a `MemoryService`
   (`ingest`, `search`).
4. Replace ADK `FunctionTool`s and `toFunctionTool(...)` with `defineTool`
   contracts, and register them with `registerTool`.
5. Replace `registerAvailableProviders()` with `logProviderStatuses()`.
6. A custom `resolveModel` returns a model id or a `ModelAdapter`
   (`resolveAdapter` from `melchizedek-agents/model`), not an ADK `BaseLlm`.
   A resolver that returned a plain `{ model, apiKey }` object returns an
   adapter built with that key instead (`new ClaudeAdapter({ model, apiKey })`
   or the provider's own adapter class); the plain object is refused.
7. Run turns through `runSyndicateTurn` where you compiled ADK agents with
   `compileGraph`, `compileSubagent` or `compileWorkflow`.

### Fixed

- **Server-side tool calls are recorded again.** A GPT or Grok answer that
  searched (web search, X search, collections) records its server-side tool
  calls as `ToolCall` events and counts them in the ledger row's
  `tool_calls`. Since 0.20.0 made the engine's loop the default, those
  calls were lost: the record lived in the deleted ADK shim. The native step
  carries them onto the final (`lib/runtime/native/step.ts`);
  `tests/nativeLedgerCounts.test.ts` pins it.

### Unchanged by design

- The stored Event JSON (`adk_sessions.events`, `adk_session_events`), the
  interrupt names (`adk_request_confirmation`, `ask_user`,
  `adk_request_input`, `adk_request_credential`) and their argument shapes,
  the A2A surface, and the table names. The ADK-written session fixtures
  (`tests/fixtures/sessions`) resume.

### Added and changed

- **One output-token meaning on the ledger (ADR 0107).** For every
  provider, `output_tokens` (and `llm.tokens.output`) excludes the thinking
  and `thinking_tokens` carries it, so output plus thinking is the
  provider's own output count. This is what the engine's loop has written
  since 0.20.0; it supersedes the ledger clauses of ADR 0056 and ADR 0057,
  which kept the provider's meaning on the ADK path. Rows written before
  0.20.0 for GPT, Grok, Kimi and the gateways used that older meaning: a
  query comparing output across that boundary subtracts `thinking_tokens`
  from those rows.

- **New exports.** From the barrel and `melchizedek-agents/runtime`:
  `RuntimeRemovedError`, and the types `SessionService`, `Session`,
  `SessionKey`, `MemoryService`, `MemoryEntry`, `MemoryIngestOptions`,
  `MemorySearchRequest`, `MemorySearchResult` and `TurnEvent`. From the
  barrel: `UnsupportedOnRuntimeError`, `logProviderStatuses`, and the types
  `Tool` and `ToolContext`.
- **An import-graph test holds the line** (`tests/importGraph.test.ts`):
  nothing under `lib/` or `scripts/` names Google ADK, and `@google/genai`
  is imported only by the Gemini adapter and its genai mapping, the image
  tools and memory embeddings.

- **A workflow syndicate runs its whole graph as a dispatch route or a
  workflow node (ADR 0106).** A `yaml_reference` to a workflow syndicate
  used to run its orchestrator alone there; it now runs the whole graph on
  the child session filed under the entry's name, as a delegated subagent
  already did (ADR 0098). As a plan-dispatch route its last output is the
  turn's answer, and the conversation keeps the message and that answer. As
  a workflow node its last output is the node's output. A `map` over
  one and an `ask_user` node inside one are refused by name. Each nested
  walk has its own node-run ceiling (ADR 0105). **Breaking for a direct
  caller:** `compileSubagentSpec` refuses a workflow reference by name
  instead of compiling its orchestrator; compile the entry
  with `compileEntrySpec`. `melchizedek-agents/compile` adds
  `compileEntrySpec`, `EntrySpec`, `workflowAgentSpecs`,
  `workflowEntryNames` and `WorkflowSpec.workflows`; the exports map and the
  barrel are unchanged.

- **Skill scripts on a workflow node (ADR 0106).** `skills.scripts: local`
  is allowed on a workflow node's agent: each `run_skill_script` call pauses
  the node and the walk for a person's approval, as `require_approval` does,
  and runs once after it, with the minimal script environment of ADR 0086.
  Still refused on an agent a `map` node runs.

- **Docs: `config/agents/syndicateSchema.yaml` describes the engine as it
  runs.** Its comments say that the runtime runs every key, explain the ADK
  spellings and "Maps to:" lines as spellings, prefer
  `reasoning:` over `generateContentConfig.thinkingConfig`, and no longer
  call Gemini "ADK-native", plan-dispatch "A2A-only", or `require_approval`
  unsupported inside a workflow. Comments only.

- **A workflow walk has a node-run ceiling (ADR 0105).** `max_steps`
  counts model calls, so a routed cycle through nodes that make none (a tool
  node and its route step looping on each other) ran until the turn's
  deadline. A walk now starts at most
  `max(20 × max_steps, 100)` node runs (1,000 at the default of 50); the run
  that would pass it fails its node with `NodeRunLimitError`, stored as the
  workflow's node-error event, and the turn fails with the new error code
  `NODE_RUN_LIMIT` and the progress line `Stopped: the workflow reached its
  limit of <n> node runs`. A legitimate loop under the ceiling is unchanged;
  raise `max_steps` to raise it.

- **Docs: the shipped documentation describes the engine as 1.0.0 runs it
  (WS5-3, WS5-2b).** `README.md`, `QUICKSTART.md`, `DOCUMENTATION.md`,
  `AGENT_SETUP.md` and the agent skills under `skills/` describe the
  engine's own loop, model contract, tools, sessions and workflow
  scheduler, with no ADK to install, and no longer call Gemini
  "ADK-native".

## 0.20.0 — 2026-10-08

Release 0.20.0: the native runtime is the default, and `@google/adk` is an
optional peer (ADR 0102).

### Breaking — read before upgrading

- **Breaking: the native runtime is the default (WS5-1, ADR 0102).** A
  turn with no `runtime` option and no `MELCHIZEDEK_RUNTIME` now runs on the
  engine's own loop and scheduler (`DEFAULT_RUNTIME` is `native`), on every
  surface: `runSyndicateTurn`, the A2A server, the bins, the wiki agents.
  It stores the events the ADK runtime stores, and every session ADK wrote
  resumes under it (`tests/sessionFixtures.test.ts`, ADR 0045's stop rule),
  so a deployment that upgrades keeps its conversations. **To stay on ADK**
  for this release: install `@google/adk@~2.2.0` beside the package and set
  `MELCHIZEDEK_RUNTIME=adk` (or pass `runtime: 'adk'`); a conversation can
  move between the runtimes either way. What differs on native: approval
  gates on workflow nodes run on native only (ADR 0098); `context:`
  compaction, `mode: task` and workflows run on the engine's ports of ADK's
  compactor, task mode and scheduler (ADR 0078, ADR 0081, ADR 0087, ADR
  0095); a Gemini agent is not shown the reflection tool and stores no
  `turnComplete` (ADR 0097, ADR 0100); self-correction's reflection call on
  Gemini 3 is signed (ADR 0103); a caller's `transformAgent` is ADK-only,
  and an `ask_user` tool listed on a workflow agent node (rather than an
  `ask_user` node) is refused, each with `UnsupportedOnRuntimeError` before
  any model call (ADR 0073, ADR 0092). **1.0.0
  removes the adk runtime** (ADR 0045).
- **Breaking: `@google/adk` is an optional peer dependency.** npm no longer
  installs it with the package; nothing on the native runtime loads it, and
  `lib/adkPeer.ts` is the one module that tries to. Without it, everything
  only ADK runs fails with the new `AdkNotInstalledError`, which names the
  package and the install command: `MELCHIZEDEK_RUNTIME=adk`,
  `compileGraph` / `compileSubagent` / `compileWorkflow`, `retryPlugins`,
  `GEMINI_ADAPTER=adk`, a wiki agent on adk, and the ADK face of a tool, a
  model shim or a session store (their `runAsync`, `generateContentAsync`,
  `appendEvent`). The engine's classes that extend ADK's (the
  `FunctionTool`s in the tool registry, the model shims, the session
  stores) still construct and still carry their own Tool, adapter or store;
  with ADK installed they are ADK's own classes, as before. An install of
  ADK that fails to load for another reason is still an error. A
  TypeScript consumer without ADK sees ADK's types in the declarations as
  unresolved (use `skipLibCheck`). The package now uses a top-level
  `await` to load the peer, so it cannot be `require()`d from CommonJS.
- **Breaking: a Gemini id gets the engine's `GeminiAdapter` by default
  (ADR 0100).** `resolveAdapter` from `melchizedek-agents/models/registry`
  and `geminiAdapterChoice()` default to `engine`; `GEMINI_ADAPTER=adk`
  (or `{ gemini: 'adk' }`) keeps `AdkGeminiAdapter` for this release, with
  `@google/adk` installed. The adk runtime keeps `TracedGemini`.
- **Breaking: `registerTool` refuses the framework's reserved names.**
  `adk_request_confirmation`, `adk_request_credential`,
  `adk_request_input`, `adk_handle_model_error`, `transfer_to_agent`,
  `set_model_response`, `finish_task`, and `ask_user` unless it is the
  framework's own tool, are refused as the registry name or the tool's own
  name, with `{ override: true }` too: a tool under one of them would be
  read as the framework's interrupt, delegation or answer.
  `RESERVED_TOOL_NAMES` is exported from `melchizedek-agents/tools`.
- **Breaking: a workflow `map:` node refuses `retry` and `timeout`
  (ADR 0103).** Neither runtime ever applied them: each item of a map runs
  under the mapped agent's own node entry, as ADK runs it. A YAML that set
  them on the map entry loaded and silently ignored them; it is now refused
  at load with `workflow.nodes.<Map>.retry — retry on a map node is not
  applied: each item runs under its agent's own retry; set it on
  nodes.<Agent>` (and the same for `timeout`). Move the keys to the mapped
  agent's entry. No shipped example or template sets them.

### Added and changed

- **The doctor prints the runtime (ADR 0102).** `melchizedek-doctor` opens
  with a `runtime` line: the runtime in use, where it came from
  (`MELCHIZEDEK_RUNTIME` or the default) and whether `@google/adk` is
  installed, with its version. `--check` also fails when
  `MELCHIZEDEK_RUNTIME=adk` is set without ADK, or holds a value no turn
  accepts. `runDoctor()` returns it as `runtime`, and `runtimeReport` is
  exported from `lib/doctor.ts`.
- **New exports.** From the barrel and `melchizedek-agents/runtime`:
  `describeRuntime` (the runtime and its source), `RuntimeSource`,
  `AdkNotInstalledError`, `adkInstalled`, `InProcessSessionService` (a
  session store that needs no ADK) and `asAdkSessionService` /
  `asSessionService`; the barrel also exports `DEFAULT_RUNTIME` and
  `RuntimeName`. A turn without ADK takes
  `sessionService: asAdkSessionService(new InProcessSessionService())`.
  The exports map does not change.
- **CI consumes the packed tarball twice**: without `@google/adk` a shipped
  example's turn runs on native, and with it the same turn runs on adk.

- **The native loop's security gate (WS5-5, ADR 0101).** A model's answer is
  now held to the model contract before either runtime stores it:
  `modelResponseToLlmResponse` in `melchizedek-agents/models/genaiMapping`
  drops a part the contract does not allow (an unknown kind, `null`, a text
  part whose text is not a string, a tool result) and coerces a tool call's
  name, id and arguments (`{}` for none, `{ raw }` otherwise); the new
  `contractModelResponse` export is that check. A call's arguments or a
  tool's result nested deeper than 64 levels is replaced by a short note
  (`TOO_DEEP_ARGUMENTS`; on the native runtime `TOO_DEEP_RESULT`), where it
  used to fail that turn and every later one on the session. A
  `yaml_reference` chain that reaches itself, or goes past 16 levels, now
  fails the compile with an Error naming the chain, on both runtimes; it
  used to overflow the stack and stop the process. On the native runtime a
  call id `__proto__` opens its approval as any id does, a credential
  request in an event the user wrote is not pending, a resumed OAuth call
  is the one the agent made, and a replayed grant runs nothing.
  `wiki/operations/native-loop-security.md` is the threat model;
  `tests/nativeFuzz.test.ts` fuzzes the loop.
- **On the native runtime, self-correction's reflection call is signed on
  Gemini (ADR 0103).** When a Gemini 3 model calls the reserved
  `adk_handle_model_error` tool, or answers `MALFORMED_FUNCTION_CALL`, the
  reflection call stored in its place now carries the replaced call's
  `thoughtSignature`, or Gemini's documented placeholder
  (`skip_thought_signature_validator`) when there was none, so the next
  request no longer fails with Gemini's "missing a thought_signature" 400.
  On Gemini 2.x only a carried signature is added. The ADK runtime is
  unchanged: ADK's plugin still stores the call unsigned. The stored event
  differs from ADK's by that one field. `PLACEHOLDER_THOUGHT_SIGNATURE` is
  still exported from `melchizedek-agents/models/geminiAdapter`.

- **A workflow node's `retry` takes `exceptions` and `jitter` (ADR 0103).**
  `retry: { exceptions: [NodeTimeoutError] }` retries only a failure whose
  error class or `name` is listed; `jitter` sets the backoff's randomness
  (0 = none, default 1). Both runtimes honour them: the ADK runtime hands
  them to ADK's `retryConfig`, the native scheduler applies them as ADK's
  `retry_utils` does. `syndicate.schema.json` is regenerated; the `exports`
  map is unchanged.

- **The capability matrix's Gemini column is asserted on the engine's own
  Gemini adapter (WS3-6, ADR 0100).** Every Gemini cell is now evidence
  `test`, checked against the request `GeminiAdapter` sends through the
  real `@google/genai` client, as every other column is; `npm run doctor --
  --matrix` says so. On the native runtime a Gemini agent's stored events no
  longer carry `turnComplete`, as the ADK runtime's never have; nothing reads
  the field. A Gemini answer that ran code through the engine's adapter
  (`GEMINI_ADAPTER=engine`, or `GeminiAdapter` behind the shim) now stores
  the `executableCode` and `codeExecutionResult` parts as ADK's Gemini stores
  them, where the session held none before; `partsToGenai` in
  `melchizedek-agents/models/genaiMapping` is the mapping that writes them
  out. `scripts/gemini_engine_check.ts` is the live check gate G3 runs:
  grounding, code execution, a function tool beside server-side tools, and a
  two-turn session, with `GeminiAdapter` on both runtimes. `GeminiAdapter`
  becomes the default in 0.20.0 (see Breaking above).

- **A workflow syndicate can be a subagent, and a workflow node can carry
  an approval gate (WS4-7, ADR 0098).** A DELEGATE syndicate's
  `yaml_reference` to a `workflow:` syndicate now runs the whole graph as
  the subagent tool, under the entry's name and description, on both
  runtimes: the graph's last output is the tool's answer. Before, only the
  nested syndicate's orchestrator ran. A nested workflow with an
  `ask_user` node is now refused by name at compile time (its pause could
  not reach the caller); as a dispatch route or a workflow node, a
  workflow syndicate is still its orchestrator alone. `require_approval`
  on a workflow node's agent now validates (except on an agent a `map`
  node runs): on the native runtime the gated call pauses the node and the
  turn ends `input-required` with `result.approval`, and the person's
  decision runs or refuses the pinned call once and walks on; another
  message repeats the request. On the ADK runtime a gated workflow throws
  `UnsupportedOnRuntimeError` before any model call, because ADK's resume
  restarts the node and never runs the call. `melchizedek-agents/compile`
  adds the `workflow` kind to `SpecTool`, and exports
  `compileWorkflowSpec` and the `WorkflowSpec` type.
- **A Gemini agent on the native runtime is no longer shown the reflection
  tool (WS4-6b, ADR 0097).** With `retries.model_errors` on (the default),
  native declared `adk_handle_model_error` to every model. ADK's own Gemini
  never sends it, and a Gemini 3 model that called it on native failed its
  next step with Gemini's missing `thought_signature` 400 (a workflow
  node then failed the turn `NODE_FAILED`). Native now sends a Gemini model
  the same tools as ADK; a model on any other provider, or a Gemini adapter
  a resolver returns behind `adkShim`, is still told of the tool, as on ADK.
  ADK turns are unchanged.

## 0.19.0 — 2026-10-08

The native runtime ships in this release as an opt-in: set
`MELCHIZEDEK_RUNTIME=native` or pass `runtime: 'native'` to `runSyndicateTurn`.
`adk` stays the default (ADR 0099). The `@google/adk` peer dependency is
unchanged.

### Breaking — read before upgrading

- **Breaking: a skill script no longer inherits the server's environment
  (ADR 0086).** An approved `run_skill_script` starts from PATH,
  HOME/USERPROFILE, TMPDIR/TEMP/TMP, LANG, LC_*, TZ, the user's name and
  the Windows essentials, and nothing else: provider keys, `DATABASE_URL`
  and the server's bearer secrets no longer reach it. A script that relied
  on an inherited variable must now name it in the agent's YAML, under the
  new `skills.env` (names only), or under `skills.secret_env` when the
  name looks like a secret (KEY, TOKEN, SECRET, PASSWORD, AUTH, DATABASE,
  …), which `skills.env` refuses. Both need `scripts: local`. A script's
  stdout and stderr are each cut at 20,000 characters, ending with
  `[stdout truncated: N more characters not shown (the limit is 20000)]`.
  The same on both runtimes. `LocalScriptExecutor` takes `envNames`,
  `sourceEnv` and `maxOutputChars`; `lib/tools/skills/env.ts` is new. The
  `exports` map is unchanged.
- **Breaking for subclasses of `OpenAiCompatibleLlm`: the chat-completions
  adapters move onto the model contract (ADR 0057).** New modules under
  `melchizedek-agents/models/`:
  - `chatCompletionsAdapter`: `ChatCompletionsAdapter`, the base that turns a
    `ModelRequest` into a chat-completions body and a completion (JSON or
    SSE) into contract responses; `ChatCompletionsRequest` and
    `OlderSpelling`; `chatUsage` and `sumUsage` (usage in the contract's
    meaning); `splitThinkBlocks`, `ThinkStreamSplitter`,
    `REASONING_CONTENT_KIND` and `ENGINE_CALL_ID_PREFIX`.
  - `ollamaAdapter` (`OllamaAdapter`), `kimiAdapter` (`KimiAdapter`, and
    `isKimiK3`, `wantsReasoningReplay`, `MOONSHOT_BASE_URL`, which
    `models/kimiLlm` still exports) and `gatewayAdapter` (`GatewayAdapter`).

  `OpenAiCompatibleLlm` is now an `AdkShim` whose constructor takes the
  adapter, and its protected hooks (`endpointUrl`, `headers`,
  `wireModelName`, `extraBodyFields`, `httpError`, `noAnswerError` and the
  rest) move to `ChatCompletionsAdapter`, on contract types. A provider of
  your own subclasses `ChatCompletionsAdapter` and runs under ADK as
  `adkShim(adapter)` or as an `OpenAiCompatibleLlm` subclass. `OllamaLlm`,
  `KimiLlm` and `GatewayLlm` keep their constructors, ids, error codes and
  wording, and the shape of what they yield: usage counts the reasoning in
  `candidatesTokenCount` as before, so the ledger's counts are unchanged.
  `models/openAiCompatibleLlm` adds `olderSpellingOf` and
  `chatUsageMetadata`. `AdkShim` gains a protected `toModelRequest` seam
  beside `toLlmResponse` (ADR 0056); the chat shims override both.

  What reaches the provider changes only where the contract maps a field
  the old classes ignored or spelled as written:
  - `stopSequences` are sent as `stop`.
  - A function-calling mode is honoured: `NONE` sends no tools; the gateway
    sends `ANY` as `tool_choice: required` or the named tool, and Kimi and
    Ollama weaken it to auto (`llm.tool_choice.weakened` on the span).
  - The older spelling's reasoning follows ADR 0047's mapping, as
    `reasoning:` already did: `thinkingConfig.thinkingBudget` alone now
    travels as its level (`0` is `none`), `reasoningEffort: medium` on
    `kimi-k3` is sent as `high`, and `minimal` as each model's `none`.
    A word that is no level (`max`, `xhigh`) is still sent as written.
  - A tool call stored without an id is sent with one, matched to its
    result, where the result's `tool_call_id` was empty.
  - The no-answer hints name `reasoning: none` (the older spelling too).
  - Every error a chat shim yields carries its retry verdict
    (`customMetadata['error.retryable']`, `false` where there was none) and
    `turnComplete`. A call cut off by a cancelled turn is never retryable,
    even when its last status was a 503, so no fallback answers a
    cancellation.
- **Breaking for subclasses of `GptLlm`: the vendor hooks move to
  `GptAdapter` (ADR 0056).** `providerId()`, `baseURL()`, `apiKeyFromEnv()`,
  `missingKeyMessage()`, `clientOptions()`, `reasoningParam()`,
  `replaysReasoning()` and `endpoint()` are overridden on a `GptAdapter`
  subclass now, as `GrokAdapter` does, and a `GptLlm` subclass returns it
  from `protected static createAdapter(options)`. Code that only constructs
  or registers `GptLlm` and `GrokLlm`, or imports their exported functions,
  is unaffected.
- **Breaking for one import path: `toFunctionTool` moves to
  `melchizedek-agents/tools/adkTool` (ADR 0051).**
  `melchizedek-agents/tools/toolContract` no longer exports it, so that
  module loads nothing from `@google/adk`. Import it from
  `melchizedek-agents`, which still exports it, or from the new subpath.
  The `exports` map is unchanged.

### Changes

- **Workflow syndicates run on the native runtime (WS4-6, ADR 0095).**
  A `workflow:` syndicate no longer throws `UnsupportedOnRuntimeError` on
  `runtime: 'native'` (or `MELCHIZEDEK_RUNTIME=native`): the engine's own
  scheduler walks the graph, and `runSyndicateTurn` returns the same
  result, stored events, progress lines, `answer.nodeErrors`, text deltas
  and ledger rows as on ADK. An `ask_user` node pauses the turn
  `input-required` with `result.input`, and the next message resumes it,
  also in a session ADK paused. Two new outcomes on native: a session
  paused inside an agent node or a map item (which only ADK resumes) fails
  the turn with error code `RESUME_UNSUPPORTED` instead of starting the
  graph again, and an `ask_user` tool on a workflow node's agent in a
  config that skipped validation throws `UnsupportedOnRuntimeError`
  before any model call (the schema refuses it on both runtimes). A
  native workflow turn traces `workflow.invoke`, `node.execute` and
  `tool.execute` spans, so each model call's ledger row names its node's
  agent. ADK turns are unchanged.
- **Ollama structured output enforces the schema (ADR 0096).** An
  `ollama/` agent with an `outputSchema` now sends `response_format:
  json_schema` with the schema in its strict form, as Kimi and the gateway
  do, where it sent `json_object` and the schema was not enforced. JSON
  mode without a schema still sends `json_object`. Ollama 0.5.0 or later is
  required for the schema to hold: an older server ignores it and answers
  in free text. The capability matrix and `npm run doctor` now report
  Ollama's structured output as supported.
- **A Gemini `MALFORMED_FUNCTION_CALL` from a contract adapter is
  retried (WS2-15, ADR 0088).** `modelResponseToLlmResponse`
  (`melchizedek-agents/models/genaiMapping`) now sets `finishReason` to an
  error's code when the code is one of Gemini's finish reasons, as ADK's
  Gemini reports both. Self-correction (`retries.model_errors`) then
  retries a malformed function call on both runtimes, where it used to fail
  the turn on native and behind a shim. A stored Gemini error event can
  carry its own finish reason (`RECITATION`, say) where it carried
  `SAFETY` or `OTHER`.
- **On native, a custom ADK model class from `resolveModel` is refused
  (WS2-15, ADR 0088).** A `compile.resolveModel` that returns an ADK
  `BaseLlm` which is neither a shim nor ADK's Gemini now makes a
  `runtime: 'native'` turn throw `UnsupportedOnRuntimeError` before any
  model call. This covers an agent's model, a subagent's,
  `fallback_model` and `summary_model`. Native used to run the registry's
  model for that id instead. To run such a model on native, return its
  `ModelAdapter`, or `adkShim(adapter)` from
  `melchizedek-agents/models/adkShim`. ADK turns are unchanged.
- **A user-authored `ask_user` call is no question (WS2-15, ADR 0088).**
  `pendingQuestion` ignores an `ask_user` call in an event the user
  authored. A message that forges one no longer turns the next message
  into its answer, on either runtime.
- **The native runtime sends a request, and reads a thrown failure, as
  ADK does (WS2-12, ADR 0084).** On `runtime: 'native'` (or
  `MELCHIZEDEK_RUNTIME=native`) a request goes out under the resolved
  model's own id, as ADK's `LlmAgent` sends it, so a `resolveModel` that
  answers a YAML id with a model under another id (a gateway stand-in, an
  alias) gets that model's thinking and reasoning replay. A model that
  throws no longer throws out of `runSyndicateTurn`: the turn fails on
  ADK's `UNKNOWN_ERROR` event (or a JSON error body's code), and a thrown
  provider-side failure is answered by `fallback_model`, as on ADK. The
  turn-level test suites run on both runtimes. `npm run parity` now runs
  its turns on the runtime `MELCHIZEDEK_RUNTIME` names. The `exports` map
  is unchanged.
- **The skills harness no longer builds on ADK (ADR 0083).** An agent's
  `skills:` block loads, reads and runs skills through the engine's own
  modules (`lib/tools/skills/`), the same on `runtime: 'adk'` and
  `'native'`. A model sees the same tools, parameters, results and error
  texts as before. Breaking for code that imports
  `melchizedek-agents/tools/skillToolset` directly:
  `HarnessSkillToolset` is now an engine Toolset rather than ADK's
  `SkillToolset`, so wrap it with `toAdkToolset`
  (`melchizedek-agents/tools/adkTool`) before handing it to an ADK
  `LlmAgent`. `LeanLoadSkillTool` and `GatedRunSkillScriptTool` are now
  engine Tools (`execute(args, ctx)`), not ADK `BaseTool`s. Frontmatter
  YAML is read by the `yaml` package, so a timestamp stays a string and
  `<<` merge keys are not merged. A SKILL.md over 1 MiB and a resource
  file over 8 MiB are not loaded. `lib/tools/tool.ts` adds `Toolset`,
  `ToolsetContext`, `isOwnToolset`, `toolsetOf` and an optional
  `Tool.contents` hook. The `exports` map is unchanged.
- **OAuth consent for tool credentials (ADR 0085).** On the native
  runtime, `runSyndicateTurn` takes `toolCredentials: { store, consent }`
  (both optional additions). `store` is the sealed credential store of ADR
  0072, and `consent` is `oauthConsent({ providers, redirectUri,
  credentials })` from `melchizedek-agents/tools/oauthConsent`.
  - When a call's provider is not granted, `ctx.accessToken(provider)`
    asks for consent by itself, or a tool calls the new
    `ctx.requestCredential(provider)`. The turn ends `input-required` with
    `result.consent` (`id`, `agent`, `provider`, `authUri`, `state`,
    `scopes`), stored as ADK's own `adk_request_credential` call with no
    secret in it.
  - The person's next message, after the grant is stored, runs the paused
    call again. Until then, a message repeats the request and runs nothing.
  - `createA2AApp` takes the same `toolCredentials` (plus `callbackLimit`
    and `requireCallerIdentity`, default true: the callback refuses a
    browser that does not carry the flow's user's identity). It publishes a `consent_request` data part
    beside `approval_request` and `input_request`, and mounts the consent
    callback at the path of the redirect URI. The callback completes the
    authorization-code flow with PKCE S256 and stores the grant.
  - New exports, all through existing entries: `./a2a` gains
    `consentCallback`. `./runtime` gains `pendingConsent`,
    `credentialResponsePart`, `describeConsent`, `CREDENTIAL_REQUEST` and
    the types `PendingConsent` and `ToolCredentials`. `./tools/*` gains the
    new module `oauthConsent`.
  - Also additive: `RouteDecision.decidedBy` gains `'consent'`, the audit
    trail gains the `consent.callback` event, and `ToolContext` gains
    `requestCredential`.
  - On the ADK runtime, an open consent request throws
    `UnsupportedOnRuntimeError`.
  - No change to the `exports` map.
- **A question is answered on the native runtime (ADR 0079).** On
  `runtime: 'native'` (or `MELCHIZEDEK_RUNTIME=native`), a plain-text
  message that answers an open `ask_user` call no longer throws
  `UnsupportedOnRuntimeError`: it becomes the call's response and the agent
  that asked resumes, in plan-dispatch the route, as on ADK. Both runtimes
  store the same events, so a question opened on either is answered on the
  other; `result.input` and the A2A `input_request` part are unchanged. No
  change to the `exports` map.
- **`mode: task` runs on the native runtime (ADR 0081).** It no longer
  throws `UnsupportedOnRuntimeError`: the agent's requests declare
  `finish_task` as ADK's do, and its answers are stored as ADK stores them.
  A `workflow:` syndicate, where task-mode nodes live, is still refused on
  native. `code_execution: gemini` runs on native with the same stored
  events as on ADK. No change to the exports map.
- **An approval resumes on the native runtime (ADR 0077).** On
  `runtime: 'native'`, a message carrying `approvalResponsePart(id, …)` runs
  or refuses the pinned call before the agent's next step, as on ADK, and
  stores the same events: an approval opened on either runtime resumes on
  the other. An answer whose pinned call does not bind (changed arguments,
  a request the user authored) throws ADK's `IntentMismatchError` text on
  both runtimes. No change to the `exports` map.
- **`createA2AApp` takes the engine's own stores (ADR 0080).**
  `A2AAppOptions.storage.sessionService` accepts the engine's
  `SessionService` as well as ADK's `BaseSessionService`, and
  `storage.memoryService` the engine's `MemoryService` as well as ADK's
  `BaseMemoryService`; a store or service you pass today works unchanged.
  Without durable storage, sessions live in the engine's
  `InProcessSessionService` instead of ADK's `InMemorySessionService`, with
  the durable stores' meaning (no `app:` or `user:` state shared across
  sessions). `resolveModel` returns what `CompileOptions.resolveModel`
  returns, the same type as before. The `melchizedek-serve` bin no longer
  imports `@google/adk`; ADK's logger follows the level the engine sets.
  No change to the `exports` map, `runSyndicateTurn`, or the A2A surface.
- **`context:` compaction runs on the native runtime (ADR 0078).** A
  syndicate whose orchestrator sets `context:` no longer throws
  `UnsupportedOnRuntimeError` under `runtime: 'native'`
  (or `MELCHIZEDEK_RUNTIME=native`): the native loop compacts as the ADK
  runtime does, stores the same compacted event, and charges and traces the
  summary call the same way, so a compacted session continues on either
  runtime. No change to the exports map; `ContextConfig` and
  `DEFAULT_KEEP_RECENT_EVENTS` stay exported from
  `melchizedek-agents/compile` under the same names.
- **A turn can run on the native runtime (ADR 0073).** `runSyndicateTurn`
  takes an optional `runtime` (`'adk'` or `'native'`). Without it,
  `MELCHIZEDEK_RUNTIME` decides (`adk` or `native`), and without that, `adk`,
  so nothing changes unless you ask. On `native` a single-agent, DELEGATE
  or plan-dispatch syndicate runs on the engine's own loop, with
  self-correction from `retries:` and the same root span, and returns the
  same result shape; what native does not run yet (compaction, workflows,
  task mode, `transformAgent`, answering a question) throws `UnsupportedOnRuntimeError` before any model call. Additions under the existing `exports` map:
  - `melchizedek-agents/runtime` exports `RuntimeName`, `RUNTIMES`,
    `DEFAULT_RUNTIME`, `chooseRuntime`, `runtimeSetting` and
    `UnsupportedOnRuntimeError`.
  - `melchizedek-agents/compile` exports `AgentSpec`, `SpecTool`,
    `compileSpec` and `compileSubagentSpec`, the runtime-neutral half of the
    compiler. `compileGraph` and `compileSubagent` build the same `LlmAgent`
    as before.
  - `melchizedek-agents/wiki/agentRun`: `runWikiAgent` follows the same
    flag, and takes `runtime` and (native only) `adapterFor`.
  - `.env.example` lists `MELCHIZEDEK_RUNTIME` and `GEMINI_ADAPTER`.
- **Third-party tokens for tools, sealed per end user (ADR 0072).** Apply
  migration `0013_tool_credentials.sql` (`npx melchizedek-db apply`, or
  `print` into the SQL editor) before using it. New, all under the existing
  `exports` map:
  - `melchizedek-agents/tools/auth`: the `CredentialStore` interface (`put`,
    `get` with refresh, `revoke`, `eraseUser`), `OAuthProvider` (`refresh`,
    `revoke` hooks), `ToolCredentialError`, `toolAccessToken` and
    `pinnedCredentialStore`.
  - `melchizedek-agents/tools/credentialStore`: `credentialStore({ rows,
    cipher, providers, audit })` and `memoryCredentialRows()`.
  - `melchizedek-agents/tools/credentialCipher`: the `CredentialCipher` plug
    point, `aesGcmCipher` (AES-256-GCM) and `credentialCipherFromEnv`, which
    reads the new `MELCHIZEDEK_CREDENTIAL_KEY` (32 bytes, base64 or hex).
  - `storage/postgres`: `postgresStorage({ credentials: { cipher, providers }
    })` adds `storage.credentials`; `postgresCredentialRows` and
    `postgresCredentialStore` are exported.
  - `tools/tool`: `ToolContext.accessToken(provider)`, a valid token for the
    run's own app and user, present when `createToolContext` is given
    `credentials`. No built-in tool uses it yet.
  - `EraseCounts` gains `credentials`: `melchizedek_erase_scope` and
    `DELETE /memory` remove the user's tokens too. A custom `storage.erase`
    that builds its own counts adds the field.
  - The audit trail gains `credential.put`, `credential.refresh`,
    `credential.revoke` and `credential.erase` (`AuditEventName`), with the
    provider and app and never a token.
- **The ledger reads the native loop's spans (ADR 0076).** The native loop
  (not yet selectable, WS2-10) opens `agent.invoke <name>`, `model.call` and
  `tool.execute <name>` spans in scope `melchizedek.runtime`, and a native
  run writes the same `adk_turns`, `adk_telemetry` and `adk_payloads` rows as
  an ADK run. `melchizedek-agents/observability/lineage` exports
  `ADK_SPAN_SCOPE`, `RUNTIME_SPAN_SCOPE`, `agentOfSpanName`,
  `isToolSpanName` and `isModelCallSpan`. In `observability/tracer`,
  `agentForSpan` also walks up to an `agent.invoke` span, tool time also
  sums `tool.execute` spans, and the console exporter keeps the
  `melchizedek.runtime` scope quiet as it keeps ADK's
  (`OTEL_CONSOLE_ALL_SPANS=true` prints both). In
  `observability/supabaseSpanExporter`, `isPayloadSpan` also takes a
  `model.call` span that carries `llm.payload.*`, and `toPayloadRow` reads
  `adk.invocation_id` before the turn's.
- **New entry `melchizedek-agents/model`: the model layer without ADK
  (ADR 0068).** A new path in the `exports` map, so the version is 0.19.0.
  It exports the model contract's types, `ClaudeAdapter`, `GptAdapter`,
  `GrokAdapter`, `ChatCompletionsAdapter`, `KimiAdapter`, `OllamaAdapter`,
  `GatewayAdapter`, `GeminiAdapter`, `resolveAdapter`,
  `resolveAdapterWithFallback`, `geminiAdapterSetting`, `FallbackAdapter`,
  `isProviderError`, the circuit breaker's helpers (`breakerSettings`,
  `circuitOpen`, `recordFailure`, `recordSuccess`, `resetCircuits`) and the
  prefix table (`PROVIDERS`, `providerForModel`, `providerKeyPresent`), and
  loads no `@google/adk`: install with `--legacy-peer-deps` to leave ADK out.
  - Its `resolveAdapter` gives a Gemini id `GeminiAdapter`. Asking it for
    `adk` (`gemini: 'adk'` or `GEMINI_ADAPTER=adk`) throws and names
    `melchizedek-agents/models/registry`, whose `resolveAdapter` is
    unchanged (`AdkGeminiAdapter` by default until gate G3).
  - New module `melchizedek-agents/models/adapterResolver` (through
    `./models/*`): `adapterResolver`, `routeFor`, `scopedKey`,
    `normalizeProvider`, `geminiAdapterSetting` and the resolver types.
    `models/registry` still exports `geminiAdapterChoice`,
    `GeminiAdapterChoice` and `ResolveAdapterOptions`.
  - New module `melchizedek-agents/tools/xaiSearchParams` holds
    `xaiWebSearchParamsFromEnv`, `xSearchParamsFromEnv`,
    `collectionIdsFromEnv` and `collectionsMaxResultsFromEnv`, which
    `tools/webSearchTool`, `tools/xSearchTool` and
    `tools/collectionsSearchTool` still re-export.
- **Kimi forces a tool where Moonshot allows it** (checked live on
  2026-10-08). `kimi-k3` sends `toolChoice: 'required'` as asked and a
  named tool as `tool_choice: "required"` (Moonshot refuses a named tool
  while K3 thinks, and K3 always thinks); `kimi-k2.6` sends both forced
  modes as asked when `reasoning` is `none`, and weakens them to auto
  otherwise. Other Kimi ids keep weakening both to auto. A weakened choice
  is still marked `llm.tool_choice.weakened` on the span. In the
  chat-completions base, a subclass's `toolChoiceModes` now also receives
  the request's reasoning.
- **Fix: `kimi-k2.7-code` with `reasoning: none`.** It sends no thinking
  field (the model thinks at its default) instead of
  `thinking: { type: 'disabled' }`, which Moonshot refuses for K2.7 Code
  and its highspeed variant. `kimi-k2.6` still sends `disabled`.
- **The genai mapping exports two more readers (ADR 0066).**
  `melchizedek-agents/models/genaiMapping` adds `toolChoiceOf` (an agent's
  function-calling mode as a `ToolChoice`, and `VALIDATED` as strict tools)
  and `samplingOf` (the sampling fields the contract carries). These are
  additions under the existing `exports` map. The native loop
  (`lib/runtime/native/`: one model step, and the agent loop around it,
  ADR 0071) is not in the `exports` map and runs no turn yet.
- **OpenAPI tools make their own calls (ADR 0067).** Each operation is
  the engine's own Tool, and the ADK runtime runs it through
  `toFunctionTool`; ADK's `RestApiTool` and `OpenAPIToolset` are no longer
  used. An API receives the same request as before. What a consumer sees:
  - `tools/openapiTools`: `buildOpenApiTools` returns `FunctionTool`s
    (it returned `BaseTool`s), and gains `buildOpenApiOwnTools` (own Tools,
    for either runtime) and `openApiOperationId`. `boundResult` is
    deprecated in favour of `capResult` (`tools/tool`).
  - The new module `tools/openapi/call` holds the caller: `buildRequest`,
    `callOperation`, `hostProblem`, `OPENAPI_REDIRECTS`, `redactSecrets`
    and `MAX_RESPONSE_BYTES`.
  - `require_approval` on an OpenAPI operation uses the gate every
    registry tool uses, so the approval hint and the pending and rejected
    texts are ADK's FunctionTool texts. `requireApprovalOnBaseTool`
    (`compile`) is deprecated and no longer used.
  - A credential's value is replaced with `[redacted]` in every error an
    OpenAPI tool returns; at most 8 MiB of a response is read; an operation
    whose spec requires a credential is not called when the entry sets no
    `auth`, and returns an error saying so.
  - A spec that is not OpenAPI 3.x (Swagger 2.0, or no `openapi` version)
    fails the compile with a readable error, and `~1` and `~0` in a
    `$ref` are unescaped.
- **`GeminiAdapter` covers Gemini's own features (ADR 0065).** In
  `melchizedek-agents/models/geminiAdapter` (which `resolveAdapter`
  returns only with `GEMINI_ADAPTER=engine` until gate G3):
  - Code execution (`executableCode`, `codeExecutionResult`) and
    server-side `toolCall` / `toolResponse` parts ride whole on the next
    output part as `providerState` of the new kind `CARRIED_PARTS_KIND`
    (`carried_parts`, payload `CarriedParts`), and are replayed before it
    within the current turn.
  - `toolConfig.includeServerSideToolInvocations` is sent when native
    tools sit beside function declarations, on the Gemini API only.
  - Grounding citations carry the answer span each supports, and
    urlContext's retrieved pages are cited.
  - Call ids minted by the genai mapping (`genai-noid-`) stay off the wire,
    as `adk-` ids do. `MINTED_CALL_ID_PREFIX` now lives in
    `models/geminiState` and is still exported by `models/genaiMapping`.
  - The adapter reads only `request.signal`; it no longer falls back to the
    turn's signal (ADR 0053: the caller passes it).
  - New option `placeholderSignatures` (default
    `PLACEHOLDER_SIGNATURES_BY_DEFAULT`, false) sends Gemini's documented
    placeholder `PLACEHOLDER_THOUGHT_SIGNATURE` on an unsigned current-turn
    call.
- **Fix: Gemini on Vertex AI.** The compiler asks every agent's config for
  `includeServerSideToolInvocations`, which `@google/genai` refuses on a
  Vertex AI client before sending anything ("only supported in Gemini
  Developer API mode"), so every Gemini call with `GEMINI_PLATFORM=vertex`
  failed. `TracedGemini` now leaves the flag off on Vertex AI and keeps it
  on the Gemini API.
- **Web sources for Claude, GPT and Grok.** When one of these models
  searches the web, its events now carry `groundingMetadata`, so a turn's
  grounding and the A2A server's web-sources lines list the pages it used,
  as they already did for Gemini. Before, only Gemini's answers showed
  their sources.
- **Server-side tools are markers, and MCP, remote-agent and examples tools
  are the engine's own (ADR 0062).** All additions, under the existing
  `exports` map:
  - `melchizedek-agents/tools/tool` gains `NativeToolMarker`,
    `nativeToolMarker`, `nativeToolMarkerOf`, `isNativeToolMarker` and the
    `NATIVE_TOOL` symbol. The new module `tools/nativeTools` holds the
    markers for `web_search`, `x_search`, `url_context`,
    `collections_search` and `google_search`;
  - `tools/adkTool` gains `toAdkNativeTool` and `toAdkTool`, and
    `registerTool` takes a marker;
  - `tools/mcpToolFactory` gains `loadMcpTools` (own Tools) and
    `mcpToolParameters`;
  - `a2a/remote` gains `remoteAgentOwnTool`;
  - the new module `tools/examples` holds an agent's `examples:` as an
    InstructionTool that writes ADK's ExampleTool block word for word.

  `nativeToolOf`, `wantsWebSearch` and the other sentinel checks now read
  the marker, not the class. A tool that only declares nothing under a
  server-side name is no longer treated as that tool. An MCP tool's nested
  schemas no longer carry `default`, `propertyNames`, `$schema` or a boolean
  `additionalProperties`. `propertyNames` was refused by the Gemini API.
- **The engine parses OpenAPI specs itself (ADR 0063).** A new module,
  `melchizedek-agents/tools/openapi/parse` (through the existing
  `./tools/*` pattern), exports `parseOpenApiSpec` and
  `parseOpenApiDocument`. They read an OpenAPI 3 spec into
  `OpenApiOperation`s, each with its arguments and the `ToolDeclaration`
  the model receives. `openapi:` tools keep their names and declarations:
  the parser follows ADK's rules, and `buildOpenApiTools` builds the
  same ADK tools from it. A spec is now bounded. A file over 4 MiB, more
  than 100 YAML aliases, more than a million values once its `$ref`s are
  resolved, or nesting deeper than 128 levels fails the compile with a
  readable error, as does a spec that is not an object. `toSnake` and
  `namesTool` are still exported from `tools/openapiTools`.
- **JSON mode without a schema is on the model contract (ADR 0061).**
  `ModelRequest` (`melchizedek-agents/models/contract`) gains
  `outputFormat?: 'json'`. An agent with
  `generateContentConfig.responseMimeType: "application/json"` and no
  schema sends its provider's JSON mode again on GPT and Grok
  (`text.format: { type: 'json_object' }`, as before they moved onto the
  contract), and keeps it on Kimi, Ollama, the gateway and Gemini, on the
  ADK runtime and on the contract. Claude, whose Messages API has no JSON
  mode, sends nothing for it, as before. `OlderSpelling.jsonMode`
  (`models/chatCompletionsAdapter`, new in this release) is removed:
  the chat-completions adapters read `outputFormat` instead.
- **The engine's own registry (ADR 0060).** `melchizedek-agents/models/registry`
  adds `resolveAdapter(modelId, { apiKey, keyProvider, endpoint, gemini })`,
  which returns any model id's `ModelAdapter` on the engine's contract from
  the same prefix table, gateway fallback, BYOK scoping and endpoints as
  `resolveModel`, with no ADK `LLMRegistry`; `resolveAdapterWithFallback`,
  which wraps a model and its fallback in a `FallbackAdapter`;
  `geminiAdapterChoice` and the types `ResolveAdapterOptions` and
  `GeminiAdapterChoice`. A Gemini id gets `AdkGeminiAdapter` unless
  `GEMINI_ADAPTER=engine` (or `gemini: 'engine'`) selects `GeminiAdapter`.
  `TracedGemini` moves to the new module `melchizedek-agents/models/tracedGemini`;
  `models/registry` still exports it. `registerAvailableProviders`,
  `resolveModel`, `providerStatuses` and the doctor are unchanged.
- **Base URLs lose their trailing slashes in one pass.** The Kimi
  adapter, the gateway, the endpoints module and the embeddings provider
  trimmed a base URL with a regular expression that backtracked
  quadratically on a long run of slashes (CodeQL js/polynomial-redos).
  They now share `trimTrailingSlashes` (new module
  `melchizedek-agents/models/urls`). Results are unchanged.
- **Fix: a message could stall the server in the memory search.**
  `stripHarnessBlocks` (run on every memory query and extraction
  transcript) matched an unclosed `[System Context:` marker with a pattern
  that rescanned the rest of the text once per marker, so a message of
  many such markers took seconds per search (16 s for 800,000 characters).
  The pattern now stops at any bracket and scans the text once.
- **Memory and its tools are the engine's own (ADR 0059).** Additions
  only; the `exports` map is unchanged.
  - `load_memory` and `preload_memory` are the engine's own tools, in the
    new module `melchizedek-agents/tools/memoryTools` (`loadMemoryTool`,
    `preloadMemoryTool`). A model reads the same declaration, the same
    memory note and the same recalled block as with ADK's tools. Two
    differences: a call without a string `query` returns the readable
    error instead of searching, and a failed call's error reads
    `Error in tool 'load_memory': …`, as every own tool's does.
    `require_approval` can now gate `load_memory`. Neither the preload
    tool nor the memory service's search logs the user's query any more;
    the search logs only its length.
  - `melchizedek-agents/tools/tool`: `ToolContext` gains `userContent` and
    `searchMemory(query)`, which searches the run's own silo only.
    `createToolContext` takes `memory` and `userContent`. A `Tool` may have
    `instruction(ctx)`, text for the system instruction of each request.
    New: `InstructionTool` (a tool that only writes into the instruction),
    `isInstructionTool` and `instructionToolOf`.
  - `melchizedek-agents/tools/adkTool` gains `toAdkInstructionTool`, and
    `registerTool` takes an `InstructionTool`.
  - `SupabaseVectorMemoryService` implements the engine's `MemoryService`
    (`ingest`, `search`) as well as ADK's `BaseMemoryService`, whose
    methods behave as before. `namespacedMemoryService` takes either and
    pins `search` and `ingest` too.
- **Claude runs on the engine's model contract (ADR 0055).** New module
  `melchizedek-agents/models/claudeAdapter`: `ClaudeAdapter`, a
  `ModelAdapter` that reads a `ModelRequest` and yields `ModelResponse`s on
  the Messages API (`anthropicTools`, `ClaudeModelRequest`,
  `THINKING_STATE_KIND`, `STRUCTURED_OUTPUT_TOOL`, `ANTHROPIC_PROVIDER`).
  `ClaudeLlm` keeps its name, options, `supportedModels`,
  `registerClaudeLlm()`, `buildAnthropicTools()` and `THINKING_STATE_KIND`,
  and is now that adapter behind the ADK shim, a subclass of `AdkShim`.
  Request bodies are unchanged. What does change on a Claude call:
  - its events carry `finishReason`, and `groundingMetadata` when Claude
    searched the web (see the web-sources entry above);
  - a failed tool's `tool_result` carries `is_error: true`;
  - a setup error (`MISSING_API_KEY`, `ENDPOINT_MISCONFIGURED`,
    `SDK_NOT_INSTALLED`) carries `customMetadata['error.retryable']: false`;
  - tool schemas come from `contractToolDeclaration`: `nullable` becomes a
    type that admits null, string integer bounds become integers, and
    `$schema` is left out.
  `AdkShim` gains a protected `toModelRequest(llmRequest, options)` hook.
  `melchizedek-agents/models/claudeModels` adds `ClaudeReasoning`,
  `claudeReasoningOf`, `claudeReasoningFromConfig` and
  `adaptiveThinkingFor`. The `exports` map is unchanged.
- **The session services serve both runtimes from the same rows, and
  change behaviour in five places (ADR 0058).** `SupabaseSessionService`,
  `PostgresSessionService` and `ProjectedSessionService` also implement
  the engine's own `SessionService` (`create`, `get`, `list`, `delete`,
  `append`) beside ADK's `BaseSessionService`, and
  `ProjectedSessionService` accepts a store with either interface. The
  import paths are unchanged. Through ADK's methods, to match that
  interface:
  - `listSessions` without a `userId` lists every user's sessions of the
    app on the Supabase service too, as it already did on Postgres and as
    ADK's contract says. Before, it filtered on a user named `undefined`.
    Nothing in the engine calls it; check your own callers.
  - `createSession` for an id that exists returns the conversation on the
    Supabase service, as on Postgres, instead of resetting it to no events.
    A create drops `temp:` keys from the initial state.
  - `lastUpdateTime` and `last_update_time` are the appended event's
    timestamp, as in ADK's own store, instead of the clock at append.
  - On Postgres, appending an event whose id the session already holds
    replaces that event's row instead of adding a second one.
  - A listing with no `order` comes back in creation order, and one with
    an `order` breaks ties by id, on both services. A `numRecentEvents`
    below one is ignored.

  No schema change. The bridge between the two interfaces
  (`lib/runtime/adkSessionBridge.ts`) is internal and not in the exports
  map.
- **GPT and Grok run on the engine's model contract (ADR 0048, ADR 0056).**
  New modules `melchizedek-agents/models/gptAdapter` (`GptAdapter`, the
  Responses API as a `ModelAdapter`, with `responsesInput`,
  `responsesFunctionTools`, `responsesUsage`, `responsesServerTools`,
  `streamErrorDecision` and `isOpenAiReasoningModel`) and
  `melchizedek-agents/models/grokAdapter` (`GrokAdapter`,
  `GROK_REASONING_IDS`, `XAI_BASE_URL`). `GptLlm` and `GrokLlm` keep their
  names, constructors, `supportedModels` and exports, and are now the ADK
  shim around these adapters. The ledger, the turn's token charge and
  `adk_turns.tool_calls` count GPT and Grok calls as before: output tokens
  include reasoning, and server-side searches stay on the event's
  `customMetadata`. `AdkShim` gains a protected `toLlmResponse(response)`
  hook for that. What changes on the wire and in the events:
  - `grok-4.6` takes `reasoning.effort` and replays its encrypted reasoning,
    as `grok-4.5` and `grok-4.7` do.
  - A failure a stream reports (`response.failed`, an `error` event, or an
    SSE frame named `error`) carries a retry verdict when it names a
    retryable status or the code `server_error`, `rate_limit_exceeded` or
    `vector_store_timeout`, so the fallback model answers it.
  - An aborted stream ends in an error final instead of the text so far.
  - A user-turn image given by an https URL reaches GPT and Grok, and a PDF
    goes as `input_file`; `top_p` is sent beside `temperature`; a call
    without an id gets one minted from its position, shared with its result.
  - JSON mode without a schema (`responseMimeType: 'application/json'`
    alone) and the older spelling's `xhigh` and `max` effort words have no
    contract field and are no longer sent to GPT or Grok.
  - Final events carry `finishReason`, as every shimmed adapter's do.
- **The engine's own event, session and memory interfaces (ADR 0052).**
  Internal modules for the native runtime, not in the exports map, so
  nothing a consumer imports changes: `lib/runtime/events.ts` (`TurnEvent`,
  the stored ADK Event JSON typed, with a parse that keeps every field and
  ADK's `isFinal`), `lib/runtime/sessions.ts` (`SessionService` and an
  in-process store) and `lib/runtime/memoryService.ts` (`MemoryService`).
  Stored sessions and the session services are unchanged.
- **The skills say what `reasoning:` does on each Claude generation (ADR 0049).**
  `melchizedek-models`, `melchizedek-author`, their briefs, `DOCUMENTATION.md`
  and `syndicateSchema.yaml` say that later Claude models take `reasoning:` as
  adaptive thinking at an effort, with `none` as the model's off switch, or
  `low` effort on Opus 5 and 5.5, Fable and Mythos. The 1,024 floor holds on
  Claude 4.6 and earlier only, and the non-streaming limit on a
  `budget_tokens` above about 19,000 holds on every Claude model.
- **Tools are the engine's own (ADR 0051).** New module
  `melchizedek-agents/tools/tool`:
  - `Tool`: `name`, `declaration()` (the model contract's
    `ToolDeclaration`) and `execute(args, ctx)`.
  - `ToolContext`: ids, a `state` view whose writes land in
    `stateDelta`, `actions.skipSummarization`, `requestConfirmation` and
    `confirmation`, and the abort `signal`. `createToolContext()` and
    `toToolContext()` build one.
  - `requireApproval(tool)`, the `longRunning` marker with
    `LONG_RUNNING_NOTE` and `isLongRunning`, `capResult` and
    `MAX_RESULT_CHARS` (20,000, the limit OpenAPI and MCP results already
    use), and `toolOf(value)`, which finds the Tool behind a registry entry.

  `defineTool` returns a Tool that is still a `ToolContract`. Its
  `execute` validates the arguments before the handler runs, and the
  handler gets a complete `ToolContext`; `executeContract` validates such
  a Tool once. `defineTool` takes `longRunning` and `maxResultChars`.
  `toolContract` also exports `asTool`, `DefinedTool` and `ToolSpec`.
  `toFunctionTool` takes a Tool or a contract, and `registerTool` takes a
  contract, any Tool or an ADK tool.
- **Every registry tool that declares a function is a Tool**, wrapped for
  the ADK runtime by `toFunctionTool`, except ADK's `load_memory`. The ADK
  runtime runs the same `FunctionTool`s, with the same approval
  interrupts and texts. `generate_image`, `inspect_image` and `ask_user`
  become contracts (`generateImageContract`, `inspectImageContract`):
  - `generate_image` and `inspect_image` now return the readable error for
    arguments their schema refuses, instead of calling Gemini;
  - an `ask_user` call with invalid arguments returns the error to the
    model instead of pausing the turn on it.
- **Tool schemas: defaults are optional, and records keep their values.**
  On every surface (the declaration, the ADK `FunctionTool` and the MCP
  `tools/list` entry), a zod schema is exported for its input side
  (`io: 'input'`), so a field with a default is no longer listed as
  required. A record's value schema (`additionalProperties`) is kept on
  both paths, and its `propertyNames: { type: 'string' }`, which says
  nothing in JSON, is left out: a live Gemini call refuses that keyword
  with a 400 and accepts the value schema. `toGeminiSchema` walks by schema keyword, so a property named
  `additionalProperties` or `default` keeps its schema. `models/schemaNormalize`
  exports `zodInputJsonSchema`, `zodToolParameters` and `mapSchemaNodes`,
  and `contractToolDeclaration` reads an own Tool's `declaration()`.
- **Claude requests follow the model generation (ADR 0049).** `ClaudeLlm`
  reads a per-generation table from the model id. Before, every `claude-*`
  id got a thinking budget and a forced tool, which the current models refuse
  with a 400. Now:
  - Claude 4.6 and earlier keep the thinking budget.
  - Later models get adaptive thinking with `output_config.effort` from
    `reasoning:` (or `reasoningEffort`), and a summarized thinking display.
    `none` becomes each model's own off switch at `low` effort, or `low`
    effort where the model has none.
  - Structured output is `output_config.format` from Opus 4.8, Sonnet 5 and
    Haiku 5.5 on. Forced tool use is a 400 on Fable 5.1, Opus 5.5 and
    Sonnet 5.5.
  - Fable 5.1, Opus 5.5, Sonnet 5.5 and Haiku 5.5 bind thinking to the
    conversation. Their requests set `drop_block` under the
    `thinking-binding-controls-2026-08-01` beta, so a turn resumed from
    storage no longer fails on a history that changed in storage.
  - An image URL that names no type is typed by its extension. Claude on
    Bedrock and Vertex AI drops URL images, since those platforms take base64
    only, and the capability matrix says so.
  - `melchizedek-agents/models/claudeModels` exports `claudeGeneration`,
    `adaptiveThinking`, `requestedEffort`, `claudeUrlImagesOn` and
    `THINKING_BINDING_BETA`.
- **`reasoning:` sets how hard an agent reasons, on any provider (ADR 0047).**
  Write `none`, `low`, `medium` or `high`, or `{ budget_tokens: <int> }`, on
  the orchestrator or a subagent. The compiler sends each provider the field
  it reads:
  - Gemini 3: a thinking level.
  - Claude and Gemini 2.x: a thinking budget of 0, 2,048, 8,192 or 16,384
    tokens.
  - GPT, Grok, Kimi, Ollama and the gateway: an effort word.
  `generateContentConfig.thinkingConfig` and `reasoningEffort` remain
  valid as the older spelling. Setting either beside `reasoning` on the same
  agent is a load error. Agents that set neither are unchanged.
- **GPT and Grok honour an effort.** `GptLlm` sends `reasoning.effort` when
  the agent sets one (`reasoning:`, or `generateContentConfig.reasoningEffort`),
  and `GrokLlm` sends it in place of its pinned `medium`. Before, both ignored
  it. `reasoningParam` takes the request as an optional argument.
- **The model zoo and every template use `reasoning:`.** What each agent
  asks of its provider is unchanged: the templates' `includeThoughts: false`
  was already the default, and the zoo's Claude agent keeps its 2,048-token
  budget as `low`.
- **The shipped skills teach `reasoning:`.** `melchizedek-author` and
  `melchizedek-models` (and their briefs) set reasoning with `reasoning:`, show
  what each level becomes per provider and per Claude model generation, and
  describe `generateContentConfig.thinkingConfig` and `reasoningEffort` as the
  older spelling that still loads. The author skill's `assets/minimal.yaml` sets it.
- `lib/compile.ts` exports `reasoningConfig`, `withReasoning` and
  `REASONING_BUDGETS`. The `AgentYamlConfig` type gains `reasoning`, and
  `GenerateContentConfig` gains `reasoningEffort`.
- **Thinking with tool use works on Claude (ADR 0046).** The adapter writes
  the signed `thinking` / `redacted_thinking` blocks into a `providerState`
  field on the part they preceded and replays them verbatim within the
  turn's tool loop, so a thinking Claude agent can use tools and delegate.
  A step continuing another provider's or Claude model's tool call runs
  without thinking.
  New module `melchizedek-agents/models/providerState` (`ProviderState`,
  `providerStateOf`, `withProviderState`): the convention every adapter
  uses for provider-opaque reasoning state. The final event no longer
  carries `customMetadata['anthropic.thinking']`; the same blocks are on
  the part.
- **Claude agents see images.** `ClaudeLlm` sends a user-turn `inlineData`
  part as a base64 image block (`image/png` when it names no type) and an
  `https` `fileData` part as a URL image block, in the parts' order. Before,
  it dropped both. JPEG, PNG, GIF and WebP are sent; any other type, or a
  non-https URL, is dropped with `llm.image.dropped` on the span and a
  one-time warning naming the type. Images inside tool results are not sent,
  as on GPT. The capability matrix marks Anthropic image input supported.
- **The engine's own model contract (ADR 0048).** New module
  `melchizedek-agents/models/contract`, types only: `Message`, `Part`,
  `ToolDeclaration`, `NativeTool`, `ModelRequest`, `ModelResponse`,
  `ModelAdapter`, `ProviderCapabilities` and their parts. The native
  runtime and every model adapter will speak it, and no adapter uses it
  yet. `ReasoningLevel` and `ReasoningSetting` are defined there now.
  `melchizedek-agents/loadSyndicate` re-exports them unchanged.
- **Tool declarations in the contract's shape.** `models/schemaNormalize`
  exports `contractToolDeclaration(tool, { strict? })`, which builds a
  contract `ToolDeclaration` from an ADK tool or straight from a
  `defineTool` contract's zod schema; `nativeToolOf(tool)`, which names the
  `NativeTool` a server-side tool or Gemini's code executor stands for; and
  `toContractJsonSchema(schema, { strict? })`. Gemini's dialect (uppercase
  types, int64 bounds as strings, `nullable`) is converted once, at any
  depth, and the strict form reaches every nested object. Nothing calls
  them yet; `toolDeclarationFor`, `toLowercaseJsonSchema` and
  `toStrictJsonSchema` are unchanged.
- **genai `Content` maps to and from the model contract (ADR 0048).** New
  module `melchizedek-agents/models/genaiMapping`: `contentsToMessages` and
  `messagesToContents`, `contentToMessage` and `messageToContent`,
  `partToGenai`, `llmRequestToModelRequest`, `modelResponseToLlmResponse`,
  `reasoningOf`, `systemText`, `usageToMetadata`, `usageFromMetadata` and
  `isMintedCallId`, the constants `GEMINI_PROVIDER`,
  `THOUGHT_SIGNATURE_KIND`, `GENAI_PART_KIND` and `MINTED_CALL_ID_PREFIX`,
  and the types `ContractHistory`, `GenaiHistory` and
  `ModelRequestOptions`. A stored event's
  content round-trips to the same JSON: a Gemini `thoughtSignature` becomes
  `providerState` of kind `thought_signature`, a call without an id gets a
  `genai-noid-` id that is left off again on the way back, and a part the
  contract cannot hold (Gemini code execution, ADK's confirmation request)
  rides whole as `providerState` of kind `genai_part`. A failed final keeps
  its retry verdict as `customMetadata['error.retryable']` and
  `['error.status']`, which is what `FallbackLlm` reads. Nothing calls it yet;
  no adapter or stored shape changes.
- **Thinking with tool use works on GPT and Grok (ADR 0050).** On
  reasoning ids (o-series, `gpt-5*`, `grok-4.5`, `grok-4.7`), the Responses
  adapters write each run of encrypted reasoning items on the part after it
  and replay them before that part within the turn's tool loop, for the same
  provider and model only. These requests now send `store: false` and
  `include: ['reasoning.encrypted_content']`, so OpenAI and xAI no longer
  keep the response server-side, as they did by default. The guarded 400
  retry also drops the `include` and the replayed items.
  `buildResponsesInput` takes an optional `replay` argument;
  `models/gptLlm` exports `REASONING_STATE_KIND`, and `models/providerState`
  exports `currentTurnStart`.
- **Kimi keeps its reasoning across tool steps (ADR 0046).** On `kimi-k3`,
  `kimi-k2.6` and `kimi-k2.7-code`, the adapter stores each response's
  `reasoning_content` on the part that follows it and sends it back on that
  assistant message within the turn's tool loop, for the same model only,
  as Moonshot asks. A tool loop's later steps bill the replayed reasoning
  as input. `OpenAiCompatibleLlm` gains the opt-in hook
  `replaysReasoningContent()` (off by default; Ollama and the gateway keep
  it off) and exports `REASONING_CONTENT_KIND`; `models/kimiLlm` exports
  `wantsReasoningReplay`. `currentTurnStart` returns -1 when no user
  content opens the turn, so every content is then the current turn's.
- **The fallback model on the engine's own contract (ADR 0044, ADR 0048).**
  New module `melchizedek-agents/models/fallbackAdapter`: `FallbackAdapter`,
  a `ModelAdapter` around a primary and a fallback adapter, with
  `FallbackAdapterOptions` and `isProviderError`. It applies ADR 0044's
  rules to a failed final's `error.retryable` and `status`, and hands the
  fallback the request with its own model id and the caller's `reasoning`
  unchanged. Nothing uses it yet. The breaker's state moves to the new
  module `melchizedek-agents/models/circuitBreaker` (`circuitOpen`,
  `recordFailure`, `recordSuccess`, `resetCircuits`, `breakerSettings`, and
  `setBreakerClock` for tests), shared by both wrappers, so a provider
  tripped on one path is skipped on the other. `models/fallback` still
  exports `circuitOpen` and `resetCircuits`, and `FallbackLlm` behaves as
  before.
- **Any adapter on the model contract runs under ADK (ADR 0053).** New module
  `melchizedek-agents/models/adkShim`: `AdkShim`, an ADK `BaseLlm` that
  wraps one `ModelAdapter` and maps ADK's request and responses through
  `models/genaiMapping`; `adkShim(adapter, model?)`; `adkShimClass(supportedModels,
  createAdapter)`, a class ADK's `LLMRegistry` can register; and the types
  `AdkShimOptions` and `ModelAdapterFactory`. The shim charges each call
  against the turn's `max_steps`, refuses a call on a spent or stopped turn
  with the same response the ADK-path adapters give, hands the adapter the
  turn's abort signal, and opens the `llm.request` span, so an adapter on
  the contract does none of these itself. `connect()` is refused. Nothing
  registers it yet; no adapter or stored shape changes.
- **An elided tool result's size is stored the same on every server.**
  `trimEventForStorage` writes it with en-US digit grouping (`2,563 chars
  dropped before storage — …`), where it followed the server's locale
  (`2.563` in German). An en-US server stores the same bytes as before, and
  rows already stored are untouched.
- The capability matrix's Ollama and gateway `thinking_with_tools` note names
  `reasoning:` as the lever (ADR 0047), compiled to `reasoningEffort`.
- **The shipped skills cover Kimi.** `melchizedek-models` adds `kimi-*` to
  Moonshot AI in its routing table, `MOONSHOT_API_KEY` to its key list and
  `kimi-k3` to its verified ids; `melchizedek` adds the key and `kimi-*` to
  its `Model not found` line. Their briefs match.
- **`wiki_relate` appends.** A new assertion goes at the end of
  `.graph/relations.json` and every stored record keeps its place and bytes,
  where each write used to re-sort the whole file. A store that does not
  parse is refused rather than overwritten. `melchizedek-agents/wiki/entities`
  exports `appendRelation(wikiRoot, record)`, which returns `false` for a
  duplicate, and `saveRelations` writes records in the order given instead of
  sorting them.
- **Fix: `fallback_model:` answers for Claude, GPT, Grok, Kimi, Ollama and
  gateway primaries (ADR 0044).** In 0.18.0 `FallbackLlm` saw a failure only when
  the primary threw, which only Gemini does. The other adapters yield an
  error response, so their fallback never answered, and the failed call was
  recorded as a success, which reset the provider's circuit breaker. Their
  error responses now carry `customMetadata['error.retryable']` (and
  `'error.status'` when the failure had an HTTP status), set from
  `lib/models/retry.ts`'s classification, and `FallbackLlm` reads them: a
  retryable error before any output is counted on the breaker and answered
  by the fallback, a non-retryable one is passed on, and only a call that
  produced content counts as a success. Error codes and messages are
  unchanged, except that key-shaped text is now removed from the message.
  A failure GPT or Grok report inside an open stream carries a verdict too,
  from the event (see GPT and Grok on the model contract). The retry policy now counts
  HTTP 529, Anthropic's "overloaded", as retryable, so an overloaded Claude
  primary is answered by its fallback. New
  module `melchizedek-agents/models/errorResponse`: `providerErrorResponse`,
  `withRetryVerdict`, `isRetryableErrorResponse`, `errorDecision`,
  `statusDecision`, `errorText`, `ERROR_RETRYABLE_KEY`, `ERROR_STATUS_KEY`.
- **A Gemini adapter on the model contract, not yet wired.** New module
  `melchizedek-agents/models/geminiAdapter`: `GeminiAdapter` implements
  `ModelAdapter` (ADR 0048) on `@google/genai` directly, with no ADK, on the
  Gemini API or Vertex AI (`lib/models/endpoints.ts`). Schemas go as
  lowercase JSON Schema (`parametersJsonSchema`, `responseJsonSchema`).
  `reasoning:` maps through `reasoningConfig`. Thought signatures ride on
  the part as `providerState` and are replayed within the turn. Every
  failure is a final response. A `clientFactory` option takes an injected
  client. Nothing registers the adapter yet: Gemini ids are still served by
  `TracedGemini`, unchanged. `REASONING_BUDGETS` and `reasoningConfig` move
  to the new module `melchizedek-agents/models/reasoning`, so the adapter
  maps `reasoning:` without importing the compiler or ADK;
  `melchizedek-agents/compile` still exports both.
- **A temporary Gemini adapter on the contract, over ADK's Gemini.** New
  module `melchizedek-agents/models/adkGeminiAdapter`: `AdkGeminiAdapter`
  (and `AdkGeminiAdapterOptions`) implements `ModelAdapter` by mapping the
  request to an `LlmRequest` and running it through `TracedGemini` with its
  retries. Every failure is a final response: a failed call is
  `GEMINI_ERROR` with its status and retry verdict. Like every contract
  adapter (ADR 0053) it opens no `llm.request` span and charges nothing;
  behind `AdkShim` the span has `TracedGemini`'s attributes, with the
  failed call's code as `GEMINI_ERROR` where `TracedGemini` records the
  HTTP status. It serves Gemini on the native runtime until `GeminiAdapter`
  passes its live parity run, and is removed after that. Nothing registers
  it yet.
  - `models/genaiMapping` adds the reverse directions:
    `modelRequestToLlmRequest`, `llmResponseToModelResponse` (with the type
    `ModelResponseOptions`) and `nativeToolsWithoutGeminiTool`.
  - `TracedGemini` gains `generateWithRetries(llmRequest, stream?,
    abortSignal?)`, the call that `generateContentAsync` wraps in its span.
    Its spans are unchanged.
  - `traceLlmGeneration`'s `LlmCallMeta` gains `request`: a `ModelRequest`,
    or a function that returns one. `llmRequest` is deprecated and still
    recorded when `request` is absent. Every adapter in the package and
    `AdkShim` now pass `request`, so a failed call's `llm.payload.request`, and the
    `adk_payloads.request` row made from it, hold the request in the model
    contract's shape (`model`, `system`, `messages`, `tools`, …) instead of
    ADK's (`contents`, `config`, `toolsDict`). The span's other attributes
    are unchanged.
  - `GEMINI_PROVIDER` and `THOUGHT_SIGNATURE_KIND` are defined once, in the
    new module `melchizedek-agents/models/geminiState`. `models/genaiMapping`
    and `models/geminiAdapter` still export both, with the same values.

## 0.18.0 — 2026-10-06

### Breaking — read before upgrading

- **A public server states its posture (ADR 0039).** With `PUBLIC_URL` set,
  the server refuses to start until all three are set explicitly; the boot
  message names each one missing:
  - `A2A_AUTH`: `callers` or `jwt` (recommended), `header`, or `secret`
    (one shared secret: any holder can act as any user via `X-User-Id`).
  - `A2A_SERVED_AGENTS`: the agent ids to serve, or `*` for every agent.
  - `A2A_TRUST_PROXY`: proxies in front (`1` behind one load balancer), or
    `false` when clients connect directly.
- **`A2A_TRUST_PROXY` defaults to `false`** (was 1): a server reached
  directly no longer takes the client's `X-Forwarded-For` as its address.
- **A turn stops at 50 model calls** when the YAML sets no `max_steps`
  (`DEFAULT_MAX_STEPS`). A syndicate that needs more sets `max_steps`.
- **One end user runs at most 4 tasks at once** (`A2A_MAX_CONCURRENT_PER_SCOPE`,
  `maxConcurrentPerScope`; 0 = unlimited). `A2A_MAX_CONCURRENT_PER_CALLER`
  adds a per-caller cap, off by default. The refusal names the cap.

- **The `@google/adk` peer range is `~2.2.0`** (was `^2.2.0`): the tested
  minor. A new ADK minor can bring a second `@google/genai` copy, whose
  response shapes the framework pins; the range widens when a release is
  tested against it. ADK 2.2.0 is the latest published, so no install
  changes today.

- **An OpenAPI `auth` may not name one of the framework's own settings**
  (the database URL, a provider key, an `A2A_` secret: anything under the
  framework's prefixes). The YAML chooses the host too, so this was a way
  to send a secret anywhere. `OPENAPI_CREDENTIAL_ENVS` makes the rule an
  exact allowlist. ADR 0041.
- **MCP tool descriptions are cut at 1,000 characters and results at
  20,000**, each marked where it was cut.

### Changes

- **An append-only audit trail** (`melchizedek_audit`, migration
  `0012_audit_log`; ADR 0042). Every failed authentication, task outcome
  and erasure is recorded with the caller, the source address, the agent
  and task ids and a scope hash, and no content. A trigger refuses UPDATE
  and DELETE; `melchizedek_prune_audit(days)` is the retention path.
  `postgresStorage` supplies the sink (`audit`), and `createA2AApp` takes
  an `audit` option for any other. Run `npx melchizedek-db apply`.
- **The server says where memory sends transcripts.** Long-term memory's
  extraction and embedding providers default to Gemini whatever the agents
  run on; a syndicate whose agents use other providers now gets one boot
  warning naming the providers memory reaches and the variables that move
  it (`memoryDestinations`, `memoryCrossesProviders`). DOCUMENTATION gains
  "Where your data goes": every destination, its retention, and the setting
  that changes it.
- **A request can be followed across systems.** Every task record
  (`onTaskEnd`, and the JSON log line) carries `taskId` and `traceId`; the
  trace id is the one the spans and the ledger row carry. A request with a
  W3C `traceparent` header is linked from the turn's root span
  (`caller.trace_id`, and `callerTraceId` on the record); the turn keeps
  its own trace id. `validTraceparent` and `callerSpanContext` are exported
  from `melchizedek-agents/observability/tracer`. ADR 0043.
- **`fallback_model:`, an agent key, and a per-provider circuit breaker.**
  When an agent's model fails provider-side (5xx, 429, a reset, after its
  retries) before producing output, its `fallback_model` answers; after
  `MODEL_BREAKER_THRESHOLD` consecutive failures (default 5) the provider
  is skipped for `MODEL_BREAKER_COOLDOWN_MS` (30 s) by agents that have a
  fallback. A 4xx, a canceled turn and a half-finished stream are never
  redirected. ADR 0044.
- **`mcp_tools:`, an agent key**: the MCP server's tools the agent may use;
  any other tool the server lists is not exposed. On a dispatch route,
  `require_approval` may name a listed MCP tool, so a write waits for a
  person. `closeMcpConnections()` closes every open MCP connection.
- **`melchizedek-db apply` is one transaction under an advisory lock.** The
  whole install (migrations, hardening, telemetry) runs as one psql
  `--single-transaction` script that takes `pg_advisory_xact_lock` first: a
  failure anywhere rolls everything back, and two applies started together
  run one after the other. The output still names each file.
- `TaskLimiter` takes per-scope and per-caller limits and says which one
  refused (`refusal()`); `createA2AApp` takes `maxConcurrentPerScope` and
  `maxConcurrentPerCaller`; `DEFAULT_MAX_CONCURRENT_PER_SCOPE` is exported
  from `melchizedek-agents/a2a` and `DEFAULT_MAX_STEPS` from
  `melchizedek-agents/config`.

## 0.17.1 — 2026-10-06

- **Fix: a rolling deploy no longer refuses requests.** On SIGTERM the
  server closed its listener at once, while the load balancer was still
  sending it traffic. It now fails `/readyz` first and keeps serving for
  `A2A_SHUTDOWN_DELAY_MS` (default 5 s), then closes and drains. The delay
  counts inside `A2A_SHUTDOWN_GRACE_MS`, so a stop takes no longer than
  before. `A2AApp.markUnready()` does the same for an embedding app.
  ADR 0038.
- **`/readyz` fails while durable storage does not answer** (503,
  `reason: 'storage'`), so an instance that lost its database leaves the
  rotation instead of failing turns. The cause is logged once per outage;
  the answer is cached for 2 s and concurrent probes share one read, so the
  unauthenticated route cannot be used to flood the database.
- **Fix: the MCP client no longer follows redirects past the SSRF guard.**
  The SSE transport used the default fetch, which follows redirects; it now
  uses `mcpFetch`, under the rule 0.17.0 gave OpenAPI tools: same-origin hops
  get the server's check, cross-origin hops the full guard and no
  credential header.
- **Fix: a failed MCP connect closes its transport.** The SSE stream's
  reconnect timer kept running after `createMcpTools` gave up, for the life
  of the process.
- **`MELCHIZEDEK_DOTENV=off`** makes every bin ignore `.env` files and run
  on its environment alone.

## 0.17.0 — 2026-10-06

### Read before upgrading

- **Run `npx melchizedek-db apply`.** Migration `0011_erase_expired` ships
  with this version, and the server refuses to start against a database
  behind the shipped migrations.
- **A public Supabase deployment on `DATABASE_URL` must be hardened.** The
  boot-time RLS check now runs on that path; `db/hardening.sql` (which
  `melchizedek-db apply` runs) satisfies it, `ALLOW_UNHARDENED_DB=true`
  opts out.
- **Self-correction is on by default.** Retries count against `max_steps`
  and can raise spend; `retries: { model_errors: 0, tool_errors: 0 }`
  restores the previous behaviour.

### Changes

- **Behaviour change: the hardening check runs on the `DATABASE_URL` path.**
  The boot-time RLS check ran only on the deprecated supabase-js path, so a
  deployment that followed the recommended setup was never checked, and
  "fatal on public deployments without it" did not hold. `postgresStorage`
  now supplies `rlsHardening()` and the server applies the same rules
  (`lib/storage/rlsStatus.ts`): with `PUBLIC_URL` set, a Supabase database
  whose `public` tables lack RLS stops the server (set
  `ALLOW_UNHARDENED_DB=true` to accept the risk). A database with no `anon`
  or `authenticated` role, or with the tables in a private schema, passes.
  `createA2AApp`'s `storage` option accepts `rlsHardening` for custom storage.
- **Fix: OpenAPI tools no longer follow redirects past the SSRF guard.**
  ADK's REST tool calls `fetch`, which follows redirects, and the guard
  checked only the configured server: an allowed API with an open redirect
  could send a call to the cloud metadata service, and an `api_key` header
  went with it. A call now follows redirects one hop at a time
  (`lib/net/redirects.ts`): same-origin hops get the server's own check,
  cross-origin hops the full guard (even with `ALLOW_PRIVATE_OPENAPI`) and
  only content-negotiation headers. A refused hop returns an error to the
  model. Nothing changes for a fetch made outside an OpenAPI tool call.
- **Fix: `DELETE /memory` erases expired conversations.** A namespace erase
  (the default) found conversations through their live session rows, so once
  a session expired after seven idle days its ledger turns, spans, payloads
  and A2A tasks survived the erase while the response reported success.
  Migration `0011_erase_expired` replaces `melchizedek_erase_scope`: a
  namespace erase now keeps a turn or task only when its conversation is
  still live in another namespace. Run `npx melchizedek-db apply`; the server
  refuses to start against a database behind the shipped migrations.
- **Moonshot AI (Kimi) is a provider.** `kimi-*` model ids route to a new
  direct adapter (`lib/models/kimiLlm.ts`, chat completions against
  `api.moonshot.ai`), funded by `MOONSHOT_API_KEY` (`MOONSHOT_BASE_URL` for a
  proxy). Tool calling, delegation, strict structured output, streaming,
  images and `reasoning_content` work; native `web_search` is dropped with a
  warning (Moonshot's model-side search retires 2026-10-20), and thinking is
  not carried across a tool loop (K3 re-reasons each step; both stated in
  the capability matrix). `kimi-k3` takes `reasoning_effort` (pinned `high`,
  `DEFAULT_KIMI_REASONING_EFFORT`); K2.x ids take a thinking switch. With no
  direct key the gateway serves the ids as `moonshotai/…`. The doctor,
  `.env.example`, the schema comments and the docs know the provider;
  `model_zoo.yaml` gains a sixth agent, `kimi` on `kimi-k3` at low effort,
  and the Zookeeper names six providers. Cost note: `kimi-k3` is priced
  like Claude Sonnet 4.6 ($3 / $15, thinking billed as output), so
  `kimi-k2.6` is the budget tier and the gateway the cheap route to K3.
  One plain turn verified live on 2026-10-03; tool loops were not.
- **The doctor's providers line names each provider's own key.** It probed
  every provider past the fourth with a `grok-` id, so Moonshot was reported
  as missing `XAI_API_KEY`.
- **Behaviour change: self-correction is on by default.** Every turn now runs
  ADK's reflect-and-retry plugins. A model reply ADK marks malformed
  (`MALFORMED_FUNCTION_CALL`) is retried up to twice with guidance instead of
  failing the turn; a tool that throws is answered with structured reflection
  guidance and retried at most three times. Every retry counts against
  `max_steps`. Set `retries: { model_errors: 0, tool_errors: 0 }` at the root
  of a syndicate to restore the previous behaviour. ADR 0034.
- **`url_context` and `examples:`.** `url_context` lets a Gemini agent read
  the pages at URLs in the conversation, server-side; on other providers it is
  a no-op the doctor reports as dropped. An agent's `examples: [{ input,
  output }]` adds few-shot exchanges to every request (ADK's `ExampleTool`).
- **Three agent keys from ADK: `code_execution`, `context`, `mode`.**
  `code_execution: gemini` lets a Gemini agent write and run Python in
  Gemini's server-side sandbox (nothing runs on the host). `context:
  { compact_after_tokens, keep_recent_events?, summary_model? }` on a delegate
  orchestrator summarizes earlier turns once a prompt passes the threshold,
  keeping the recent ones verbatim and the full history stored. `mode: task`
  on a workflow node makes its output the arguments of its `finish_task`
  call. The schema places each where it means something. ADR 0033.
- **`openapi:`: any HTTP API as an agent's tools, from its spec.** An agent
  lists OpenAPI 3 spec files (relative to the syndicate file); every operation
  becomes a tool named from its `operationId`, its parameters the arguments,
  its summary the description. Read-only by default (GET operations only,
  unless `operations` names others); a named operation can be listed under
  `require_approval`. Credentials come from environment variables
  (`auth.bearer_env`, `auth.api_key`), never YAML, and are never stored in
  session state. Every server passes the SSRF guard (literal rules at
  compile, DNS before each call; `ALLOW_PRIVATE_OPENAPI=true` for local
  development); results are capped at 20,000 characters. On ADK's
  `OpenAPIToolset`. Worked example: `config/agents/examples/weather.yaml`
  (`npm run syndicate:weather`), with two keyless Open-Meteo specs. ADR 0032.
- **`ask_user`: an agent asks the person and waits.** A registry tool,
  `ask_user(question, options?)`, on the orchestrator or a plan-dispatch
  route. Called, it ends the turn `input-required` with `result.input`
  (`node`, `message`, `payload.options`); the next plain-text message on the
  conversation becomes the call's result and the agent resumes its own tool
  loop (a dispatch turn goes straight back to the route that asked). Over A2A
  the task carries an `input_request` data part — the same one a workflow's
  `ask_user` node publishes. A delegated subagent or a workflow node listing
  it is a load error. ADR 0031.
- **Workflows: the `workflow:` block, the third orchestration method.** A
  syndicate may be a graph: its agents are the nodes, `edges` says what runs
  after what and on which route (a map after a node routes on the `route_key`
  of its JSON output, else its text, with `default`), and `nodes` declares
  what is not an agent — `join` (fan-in), `map` (one run per list item,
  concurrently), `tool` (a registry tool as a node), `ask_user` (a pause: the
  turn ends `input-required` with the question, the next message answers,
  and the node outputs `{ reply, input }`). Any node may carry `retry` and
  `timeout`. Every node receives the previous node's output as its message
  and sees nothing else of the conversation unless its YAML says so. Runs on
  ADK's `Workflow`; `runSyndicateTurn` gains `status: 'input-required'` with
  `input` (the A2A server publishes an `input_request` data part;
  `melchizedek-chat` prints the question and takes the next line);
  `compileWorkflow` and `isWorkflowSyndicate` are exported. Not yet inside a
  workflow: approval gates, skill scripts, remote subagents. Worked example:
  `config/agents/examples/pipeline.yaml` (`npm run syndicate:pipeline`);
  ADR 0030.
- **Agent Skills in a syndicate: the `skills:` agent key and the Harness.**
  An agent may declare `skills: { dir, scripts?, tools? }`. Every skill's
  frontmatter (name, description) is appended to the agent's instruction at
  compile time, so no turn is spent discovering skills; `load_skill` reads one
  SKILL.md in full with the names of the files it ships, and
  `load_skill_resource` reads one file (`references/`, `assets/`, `scripts/`,
  the open standard's layout). A skill's `allowed-tools` frontmatter unlocks
  the registry tools the YAML lists under `skills.tools`, once that skill is
  loaded. With `scripts: local`, `run_skill_script` runs a skill's own scripts
  on the host, each run only after a person approves it through the same
  pause as `require_approval` (A2A `input-required`; `melchizedek-chat` now
  asks `[y/N]`); the model's own code never executes. Built on ADK's
  `SkillToolset` (`lib/tools/skillToolset.ts`). `config/agents/examples/harness.yaml`
  is the specimen: a generic agent that works from whatever shelf of skills
  `--bind skills_dir=…` points it at (default: this package's own suite).
- **The suite's files move to the standard `assets/` directory.**
  `melchizedek-author` ships `assets/minimal.yaml` (was `templates/minimal.yaml`)
  and `melchizedek-scribe` ships `assets/brief.md` (was `templates/brief.md`),
  so a harness, this one or any other, can read them as skill resources. A
  skill installed by an earlier release keeps its old path until it is
  reinstalled with `--force`.

## 0.16.2 — 2026-10-02

- **`OTEL_EXPORT_CONTENT=off` also drops library content attributes.** In
  0.16.1, `off` removed the engine's own conversation attributes but let
  through ADK's: its `call_llm` span carries the full model request and
  response as `gcp.vertex.agent.llm_request` / `_response`. `off` now drops
  any text attribute whose name marks content (request, response, input,
  output, args, prompt, messages, thinking, payload, …) unless the name
  marks metadata (model, name, id, finish reasons); numbers always stay.
  Verified end to end against Jaeger. **If you export OTLP with
  `OTEL_EXPORT_CONTENT=off`, upgrade.** The default `redacted` mode
  already ran the redactor on those attributes.

## 0.16.1 — 2026-10-02

- **OTLP export is filtered before it leaves** (`OTEL_EXPORT_CONTENT`).
  Spans sent to `OTEL_EXPORTER_OTLP_ENDPOINT` carried the conversation
  unredacted, while the ledger scrubs it (`TELEMETRY_REDACT`). The exporter
  now applies the same redactor by default; `OTEL_EXPORT_CONTENT=off` drops
  every conversation attribute (input, output, thinking, tool arguments and
  results, payloads) and hashes `user.id`, keeping timings, models, token
  counts, routes and errors; `raw` restores the old behaviour.

## 0.16.0 — 2026-10-02

### Breaking — read before upgrading

- **The server refuses to start on a database behind its migrations.** With
  durable storage it reads `melchizedek_schema_version` at boot; below the
  highest migration this release ships (0010), it stops and names
  `npx melchizedek-db apply`. `ALLOW_SCHEMA_MISMATCH=true` starts anyway. A
  newer database only warns. supabase-js storage now logs its deprecation
  (ADR 0021); set `DATABASE_URL` to move to `postgresStorage`.
- **The default Gemini model is `gemini-3.5-flash-lite`** (was
  `gemini-3.1-flash-lite`): `DEFAULT_GEMINI_MODEL` in `lib/config.ts`, and every
  starter-pack, template and schema example that named the old id. An agent
  that omits `model:` now runs on 3.5 Flash Lite; pin the old id in the YAML
  to keep it.
- **`@google/adk` peer is now `^2.2.0`** (was `^1.3.0`), and `@google/genai`
  is `2.25.0`. Install `@google/adk@2.2.0` beside the package. ADK and genai
  now share one genai copy, and ADK's database drivers and GCP exporters are
  optional peers, so the install is about 40% smaller.
- **The A2A server's key mode defaults to `server`.** The server's own
  provider keys pay; `X-API-Key` is no longer required; sessions and memory
  are stored under `X-User-Id` (else `default`). The old behaviour — the
  caller's `X-API-Key` pays and its hash scopes the data — is
  `A2A_KEY_MODE=byok` (`keyMode: 'byok'`). **A deployment holding data
  written by an earlier version must set `byok`, or that data is no longer
  found.**
- **A bare agent id is a file.** `/<agentId>/…` loads `<agentId>.yaml` from
  your agents directory. The registry answers only `registry:<id>`, or bare
  ids listed in `A2A_REGISTRY_AGENTS`; a registry miss is a 404 and a
  registry failure a 503, never a silent fallback to the file. The shipped
  `examples/` and `templates/` answer only ids listed in `A2A_SERVED_AGENTS`.
- **Syndicate YAML is validated at load.** Unknown keys, an invalid
  `memory_system`, a
  `dispatch.default_route` naming no subagent, and similar mistakes now
  throw one error listing every problem with its key path and a did-you-mean
  suggestion. They used to load and fail later, or silently. `subagents:`
  may be omitted for a single-agent syndicate; it reads as `[]`.
- **`runSyndicateTurn` registers the framework's model adapters** when the
  caller passes no `compile.resolveModel`, so `max_steps` and cancellation
  hold for a string model id too (ADK's own Gemini class bypassed both).
- **The agent card is A2A 1.0** (`supportedInterfaces`), served to 0.3
  clients in the 0.3 shape; requests in either version work
  (`@a2a-js/sdk` 1.3 with 0.3 compatibility). File parts are rejected
  (`rejected` state) instead of arriving as empty text.
- **Without `A2A_SERVER_SECRET` the server binds 127.0.0.1.** Binding another
  `HOST` needs the secret or `ALLOW_UNAUTHENTICATED=true`; the `.env.example`
  placeholder is refused as a secret.
- **The server no longer prints conversation content** (`[OTEL_SPAN_JSON]`
  lines) unless `OTEL_CONSOLE_SPANS=true`.
- **Node `>=22.6`** (type stripping); production runs the compiled bins.
- **`POST /v1/x-packet` and `lib/tools/xPacket.ts` left the engine.** They
  were one deployment's route. Mount your own routes with `routes`, or with
  `startServer(name, { routes })` from the new `melchizedek-agents/server`.

### The engine as a library

- **`runSyndicateTurn(options)`** — the one turn runner. The server, the
  CLI, the worker and the eval harness all call it, so plan-dispatch,
  delegation, nested syndicates, guards and the step cap behave the same
  everywhere (the CLI used to run dispatch syndicates in delegate mode).
  Plain data in and out; also `ingestTurnMemory`, `compileGraph`,
  `compileSubagent`.
- **`createA2AApp(options)`** — the A2A server as a mountable Express app,
  with plug points: `resolveRequest` (your identity system returns the
  scope key), `keyMode`, `credentials` (a provider key per request from your
  secret manager), `storage` (sessions, memory, task store, erase),
  `memory` (extractor, embedder), `routes`, limits. `melchizedek-serve` is a
  thin bin over it.
- **`registerTool(name, tool)` and `registerGuard(guard)`** — extend what a
  YAML can name, from your own code.
- **Root exports** now include the capability and gateway helpers the 0.12.0
  entry listed (`describeCapabilities`, `capabilitySummary`, `planTransport`,
  `gatewayConfig`, `gatewayProblem`, `gatewayUsable`, `GATEWAYS`,
  `GatewayLlm`), `validateSyndicateConfig`, `syndicateJsonSchema`, the
  memory providers, `eraseScope` and `namespacedMemoryService`. New subpaths:
  `./compile`, `./runtime`, `./runtime/turnControl`, `./a2a`, `./a2a/remote`,
  `./guards`.

### Fixed — behaviour the docs promised

- **The Postgres turn lock works with the server's keys.** It hashed the
  key with Postgres' `hashtextextended`, and the server's keys are joined
  with NUL separators, which Postgres text rejects: with `DATABASE_URL` set,
  every A2A turn failed taking its lock. Keys are now hashed in Node to a
  64-bit advisory-lock id.
- **Moving to `DATABASE_URL` keeps conversation history.** The Supabase
  session service stores events as a JSON array on `adk_sessions`; the
  Postgres adapter stores rows, and read none of the array, so following the
  deprecation notice cut every conversation off from its history (and shifted
  memory ingestion's event counts). The first read or append of such a
  conversation now copies its array into rows, once, in order; the array
  stays, so moving back still works.
- **Erase reaches every store** (migration `0010_erase_complete.sql`).
  `DELETE /memory` and `erase()` left the memory ingestion markers (scope key
  and conversation ids) and the task tools' list and jobs behind; they are now
  deleted too and reported as `memory_markers` and `task_tools`. A namespace
  erase keeps the task list, which belongs to the caller.
  **`npx melchizedek-db apply`** before upgrading.
- **Non-Gemini orchestrators delegate.** Claude, GPT, Grok, Ollama and
  gateway adapters sent every subagent (and `load_memory`) an empty
  parameter schema; they now send the tool's real declaration.
- **`max_steps` is enforced**, across the whole turn — orchestrator,
  subagents and nested syndicates share one budget — and exceeding it fails
  the turn with `STEP_LIMIT`. It was passed to a parameter ADK does not have.
- **`includeContents`, `outputKey`, `globalInstruction`,
  `disallowTransferToParent`, `disallowTransferToPeers`** reach ADK; they
  were parsed and dropped.
- **`tasks/cancel` cancels**, including the model call in flight; every task
  has a deadline (`A2A_TASK_TIMEOUT_MS`, default 15 minutes).
- **Per-agent cards advertise their own URLs**, declare their security
  schemes, and are readable without a model key; without `PUBLIC_URL` the
  card uses the host the request reached.
- **`memory_system: internal-only` keeps transcripts in process memory on the
  server**, as documented.
- **Memory ingestion is at-least-once**: a failed extraction, embedding or
  insert leaves the turns pending for the next task instead of dropping them.
- **`.env.example` ships no placeholder values**, and the loader ignores
  `your_..._here` values: copying the template no longer crashes the
  quickstart, funds no provider in the doctor, and cannot become a live
  secret. Installed bins read `.env` from the directory you run them in.
- **SSRF guard** (`web_extract`, MCP clients, remote A2A agents): one
  implementation that parses every IP encoding the URL parser emits
  (IPv4-mapped, NAT64, 6to4, trailing-dot names) and resolves names, refusing
  any that resolve to a non-public address.
- **Transient provider failures are retried** on Gemini and the
  chat-completions path (Ollama, gateways): 408/409/425/429/5xx and connection
  resets, jittered backoff, `Retry-After` honoured, never after output has
  started (`MODEL_RETRY_MAX_ATTEMPTS`). Grok's per-attempt timeout is 10
  minutes (`XAI_TIMEOUT_MS`).
- **`db/hardening.sql` revokes function execution from `PUBLIC`**, so the
  anon key cannot call `SECURITY DEFINER` functions. **Re-run it.**
- **A thinking model that runs out of room says so instead of answering
  empty.** On the chat-completions path (Ollama, gateways) a turn that ends
  with reasoning but no reply now yields `<PROVIDER>_MAX_TOKENS` when
  `finish_reason` is `length` (the reply never started), or
  `<PROVIDER>_EMPTY_RESPONSE` when the model stopped after thinking. Before,
  ADK dropped the empty final, logged "The last event is partial", and the
  turn returned empty text while still billing the thinking tokens. On Ollama
  the cause is usually its 4,096-token context window, which `/v1` cannot
  raise (`num_ctx` is ignored); the error names the remedies. A `<think>`
  block that never closed is scratchpad, never reply text, and a reply cut
  short keeps its text with `finishReason: MAX_TOKENS`.
  The `model_zoo` example's `qwen_local` agent sets
  `generateContentConfig.reasoningEffort: "none"`, so `npm run demo:models`
  gets an answer from the local model (ADR 0027).

### New

- **A local model that thinks without answering is retried once with
  thinking off** (ADR 0027). An Ollama turn that ends in `OLLAMA_MAX_TOKENS`
  (the context window filled while thinking) or `OLLAMA_EMPTY_RESPONSE` is
  sent again with `reasoning_effort: "none"`; the named error reaches the
  caller only if that fails too. Both attempts' tokens are counted. Skipped
  for an agent already running with `reasoningEffort: "none"`; off with
  `OLLAMA_RETRY_WITHOUT_THINKING=false`.
- The comment on `adk_session_events.ts` now says milliseconds (ADK's
  `Date.now()`), which is what it has always held.
- **Pool sizes for the server** (ADR 0021). `DATABASE_POOL_MAX` (default 10)
  and `A2A_TURN_LOCK_POOL_MAX` (default 20) bound the connections one
  instance opens, so it fits a session-mode pooler's client limit.
- **Approval gates** (ADR 0028). `require_approval: [tool]` on an agent makes
  that tool run only after a person approves the exact call: the A2A task
  ends `input-required` with the pending call (text and an
  `approval_request` data part), and `approve` / `reject` (or
  `{ approval: { id, approved } }`) on the conversation resumes it. Allowed on
  the orchestrator and plan-dispatch routes. `runSyndicateTurn` returns
  `status: 'input-required'` with `approval`; `approvalResponsePart` answers
  it. Stored function-call parts now keep Gemini's
  `skip_thought_signature_validator` signature instead of none.
- **Cloud platforms and proxies** (ADR 0023). `GEMINI_PLATFORM=vertex`,
  `ANTHROPIC_PLATFORM=bedrock|vertex` and `OPENAI_PLATFORM=azure` reach the
  provider through Vertex AI, Bedrock or Azure OpenAI with the cloud's own
  credentials (Google ADC, the AWS chain, an Azure key or Entra ID);
  `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` put a proxy in front of the vendor
  API; `<PROVIDER>_MODEL_MAP` maps ids to platform ids or deployments. The A2A
  `credentials` plug point may return a partial endpoint as well as a key.
  `@anthropic-ai/bedrock-sdk`, `@anthropic-ai/vertex-sdk` and `@azure/identity`
  are optional peers. The doctor lists each configured endpoint. Native web
  search is not sent on Bedrock, Claude-on-Vertex or Azure. Tested against
  mocks only; not live-verified.
- **A private schema** (ADR 0021). `MELCHIZEDEK_DB_SCHEMA=melchizedek` (or
  `melchizedek-db apply --schema melchizedek`) installs every table and
  function into that schema instead of `public`, so a Supabase REST layer
  never sees them; `postgresStorage({ schema })` (the bin reads the same
  variable) points its connections there. The default stays `public`, so an
  existing database needs nothing. A private schema requires `DATABASE_URL`
  (supabase-js reaches only exposed schemas).
- **Rate limits across replicas** (ADR 0021). `A2A_REDIS_URL` (with the
  optional `redis` package) counts the request limit and the failed-login
  limit in Redis, one window for every replica; in code, `limitStore` with
  `redisRateLimitStore({ command })` from `melchizedek-agents/a2a/limits`.
- **The task tools on Postgres** (migration `0009_task_queue.sql`). With
  `DATABASE_URL`, the to-do list and job queue live in Postgres: each caller
  has their own list (tool calls now carry their caller, `ToolCallContext`,
  and the task tools file records under the scope key), and any number of
  `melchizedek-worker`s claim jobs with `FOR UPDATE SKIP LOCKED` under a
  renewed lease. The JSON file stays the default. `setTaskBackend()` plugs
  in any other store.
- **Per-syndicate memory settings** (ADR 0020). `memory_extraction_model`
  picks the model that distils a syndicate's turns (default
  `MEMORY_EXTRACTION_MODEL`); `memory_retention_days` deletes facts in the
  syndicate's own `memory_namespace` older than the window, when the server
  loads it and daily after (migration `0008_memory_retention.sql`).
- **Memory ingestion commits as one unit** (migration
  `0007_memory_commit.sql`, ADR 0020). New facts, the rows they supersede
  and the session's processed marker are written in one transaction
  (`melchizedek_memory_commit`); the marker is stored, so a restart never
  re-extracts a turn. The server refuses to start when the embedder's
  dimension differs from the stored column. **`npx melchizedek-db apply`.**
- **A task whose server died is failed, not stuck** (migration
  `0006_task_leases.sql`, Postgres storage). A running task is leased to the
  instance running it and renewed on a heartbeat; when the lease expires
  another instance marks it `failed` with a message saying the server
  stopped. Apply the migration (`npx melchizedek-db apply`); the boot check
  requires it.
- **One turn at a time per conversation.** A second message on a
  conversation whose turn is still running waits for it (up to
  `A2A_TURN_LOCK_WAIT_MS`, default 30 s) and runs after it, seeing its
  exchange; past the wait it is `rejected` ("still running"). In-process by
  default; with `DATABASE_URL`, a Postgres advisory lock shared by every
  instance (`postgresStorage().turnLock`, its own pool, `lockPoolMax`).
- **Token streaming on `message/stream`** (`A2A_STREAM_TEXT=true`,
  `streamText` in `createA2AApp`). The answer arrives as chunks of an
  `answer` artifact as the model writes it; narration before a tool call is
  withdrawn, and the artifact is closed with the text the user receives
  (relay fallback and dispatch included). A syndicate with guards never
  streams. Off by default; the final status message is unchanged. The
  runtime exposes the same as `TurnEvents.onTextDelta` / `onTextReset`.
- **A versioned agent registry** (migration `0005_agent_registry.sql`, ADR
  0018). Every definition an id has held is kept in an append-only
  `adk_agent_registry_versions`, with its author, note and config hash, and
  the database records a version on every write to the active row, whoever
  writes it. `npx melchizedek-registry publish|versions|show|diff|rollback|retire`
  (library: `melchizedek-agents/registry`) validates before it writes;
  rollback re-activates a stored version. `registry:<id>@<version>` loads one
  version. Existing rows become version 1 when the migration runs:
  **`npx melchizedek-db apply`** to install it. A syndicate is versioned as a
  unit: `publish` (and `publishAgent`) stores every nested `yaml_reference` it
  reaches under `bundled_references`, and the server loads that version's
  nested syndicates from the bundle, not from files (`--no-bundle` /
  `bundle: false` opts out). Republish a nesting syndicate after changing a
  nested file.
- **The source moved to [github.com/jhwadman/melch-ai](https://github.com/jhwadman/melch-ai).**
  The package name stays `melchizedek-agents`; `repository`, `homepage` and
  `bugs` point at the new repository, which now holds the engine, its tests
  and its wiki directly. `npx skills add jhwadman/melch-ai` installs the skills.
- **Built-in authenticators** (`melchizedek-agents/a2a/identity`, ADR
  0025), chosen in the bin with `A2A_AUTH`:
  - `callers`: one bearer token per calling backend. `A2A_CALLERS` holds
    `name:sha256[:scope]`, so the config stores only token hashes. A caller
    owns a scope that does not depend on any model key, so rotating a
    provider key no longer strands sessions and memory. Mint a caller with
    `melchizedek-serve --new-caller <name> [--scope s] [--token-file f]`. A
    still-set `A2A_SERVER_SECRET` keeps working beside the tokens with its
    old scoping, so callers move over one at a time; give a caller its
    existing `a2a-<hash>` silo as its scope and no data moves.
  - `jwt`: your identity provider's tokens, verified with `jose` (JWKS or
    HS256; issuer, audience and expiry required); the scope is the user
    claim, optionally under a tenant claim.
  - `header`: a trusted user header from an authenticating gateway, accepted
    only together with the server secret.
  - In code: `createA2AApp({ ...callerTokens(parseCallers(spec)) })`, or
    `jwtIdentity`, `trustedHeader`, `sharedSecret`, `firstOf`.
  - `RequestIdentity.operator` marks an operator-issued credential (a caller
    token, the server secret); an adopter route reads it through
    `currentRequestContext()` to refuse end users (a JWT, a gateway identity).
- **Governance** (ADR 0026):
  - `runSyndicateTurn` returns `usage`: model calls plus input, output and
    thinking tokens, summed over every agent in the turn.
  - Budgets: `policy: budgets(config)` (env `A2A_BUDGETS`) sets daily limits per
    caller and per scope on tasks, calls and tokens; a task over budget ends
    `rejected` with the reason. Counters: `memoryUsageStore`,
    `postgresUsageStore`, `supabaseUsageStore` (table from
    `db/migrations/0004_usage.sql`).
  - `onTaskEnd` gives one `TaskRecord` per task; `A2A_LOG_FORMAT=json` makes
    every server line JSON.
  - `GET /metrics` serves Prometheus text behind `A2A_METRICS_TOKEN`
    (`createMetrics`).
  - With an authenticator, the rate limit counts per caller or per scope
    instead of per IP.
  - The telemetry ledger is redacted before it is written: key-shaped
    credentials by default (`TELEMETRY_REDACT`), emails, phones, cards and SSNs
    on request, or your own `setTelemetryRedactor`.
- **`keyMode: 'byok'` now holds under any authenticator**: the caller's
  `X-API-Key` pays whoever the caller is. A `resolveRequest` used to switch
  BYOK billing off. The key-hash scope applies only without an authenticator.
- **Remote agents: `a2a_agent_url:` on a subagent** — an agent served over
  A2A (1.0 or 0.3) becomes a delegation tool or a plan-dispatch route.
  Credentials from `A2A_AGENT_TOKENS`; `ALLOW_PRIVATE_A2A` for local hosts.
- **`melchizedek-init`**: start a project from any template or example in one
  command — writes `config/agents/<name>.yaml` (and what it nests) with a
  schema modeline, gives a long-term syndicate its own `memory_namespace`,
  creates `.env` from the template, and prints the next commands.
  `--list` shows what ships.
- **Database tooling: `melchizedek-db print | apply | status |
  prune-sessions`** over numbered, idempotent migrations in
  `db/migrations/` (base schema, nightly session expiry, scope erasure), then
  `hardening.sql`.
- **`DELETE /memory` erases everything stored for the calling scope** —
  facts, sessions with their subagent rows, ledger rows — with per-store
  counts; `?all=1` covers every memory namespace.
- **`memory_namespace`** (YAML): where a syndicate's long-term memory lives;
  memory tools on subagents read the root syndicate's facts.
- **Memory providers**: extraction on any model id
  (`MEMORY_EXTRACTION_MODEL`), embeddings from Gemini, OpenAI, Ollama or any
  OpenAI-compatible endpoint (`MEMORY_EMBEDDING_*`).
- **Capability matrix** (`lib/models/capabilities.ts`): provider × delegation,
  memory tools, structured output, thinking with tools, streaming, vision,
  native search — each cell backed by a request-shape test;
  `melchizedek-doctor --matrix` prints it and flags gaps per agent.
- **Server operations**: `/healthz`, `/readyz`, SIGTERM drain
  (`A2A_SHUTDOWN_GRACE_MS`), a concurrency cap, configurable rate limits,
  trust-proxy and body limit, a failed-login limiter, a boot summary.
- **Published JSON Schema** for syndicate YAML:
  `config/agents/syndicate.schema.json` (editor modeline in
  `syndicateSchema.yaml`).
- **Deploy artefacts**: `Dockerfile`, `compose.yaml` (optional Ollama and
  Phoenix), CI, `SECURITY.md`.
- The package now ships `db/`, `demo/`, `.env.example` and this changelog,
  and `package.json` names the repository.

## 0.15.0 — 2026-09-27

- **Production templates: `config/agents/templates/`.** Ten job-shaped
  syndicates built to be adapted and shipped, beside the starter pack that
  teaches: `conversational` (a keyless conversational agent),
  `support_triage` (plan-dispatch with a `handoff` fallback),
  `research_brief` (three layers, nesting `research_desk`), `review_panel`
  (ship, fix or hold a change), `draft_review` (a policy-checked loop), one
  per memory tier (`intake_extractor`, `case_desk`, `account_memory`), and
  `systems_operator` (your systems over MCP; read, plan, confirm, write).
  The package now ships the directory; `templates/README.md` maps it, and
  `npm run syndicate:conversational` runs the first.
- **The loader looks in `templates/` too.** A bare name resolves at the
  agents root, then `examples/`, then `templates/`, so an A2A route
  (`/support_triage/…`) and a nested `yaml_reference` find a template
  without a path.
- **`web_extract` names where a redirect landed.** A URL that redirects (a
  search engine's grounding link, for one) now carries a `Resolved:` line
  with the final address, so a note can cite the publisher, not the
  redirect. Output for a URL that did not redirect is unchanged.
- **The compile tier of `npm test` walks subdirectories.** It loaded only
  the root before, which in this package meant the schema file alone; it
  now compiles every shipped syndicate.

## 0.14.0 — 2026-09-25

- **Starter pack: `assistant.yaml`, the Assistant.** The generic starting
  point for your own agent, keyless (`ollama/qwen3:8b`): the orchestrator
  converses, a Summarizer reads pasted text or up to five URLs
  (`web_extract`), a task list outlives the conversation, and longer work is
  queued as background jobs. `npm run syndicate:assistant`.
- **Five task tools.** `task_add`, `task_queue`, `task_list`, `task_get`,
  `task_update` (`lib/tools/taskTools.ts`), registered by name in the tool
  registry. One local JSON store for to-dos and jobs:
  `MELCHIZEDEK_TASKS_FILE`, default `outputs/tasks.json`. Single-user by
  design; do not serve them on a shared A2A endpoint.
- **`melchizedek-worker`: the background worker.** A fifth bin (and
  `npm run assistant:worker`) claims queued jobs one at a time, runs each
  through one agent compiled from YAML (default `--syndicate assistant
  --agent Worker`; any syndicate and agent), and writes the result back for
  `task_get`. `--once` drains the queue and exits (cron); otherwise it polls
  (`--interval`, default 30 s). The tools only write the queue; they never
  run a job.

## 0.13.0 — 2026-09-24

- **Starter pack: `research.yaml`, Research.** Questions about clinical and
  biomedical evidence, answered from trial registries and the peer-reviewed
  literature. Plan-dispatch: a triage model names one of three routes
  (`define`, `lookup`, `landscape`), and each route holds its own tools, so
  every tool call is on the answering turn's stream. `guards: [science]`
  marks any DOI, PMID or NCT number no tool returned, checks retractions, and
  catches a trial acronym attached to the wrong identifier.
- **Seven science tools, keyless.** `search_literature`, `search_preprints`,
  `search_trials`, `resolve_identifier`, `cited_by`, `survey_field`,
  `check_retraction` (`lib/tools/scienceTools.ts`), reading Europe PMC,
  ClinicalTrials.gov, Crossref and OpenAlex. Registered by name in the tool
  registry, and served to MCP clients by `npm run mcp:science`
  (`scripts/science_mcp_server.ts`, :8934). Set `SCIENCE_API_CONTACT` to an
  address you read to join the sources' polite request pools.
- **The `science` guard** is now registered in `lib/guards/index.ts`.
- **`melchizedek-skills`: the framework as a skills suite.** A fourth bin
  (and `npm run skills:install`) copies `skills/` — six Agent Skills in the
  open SKILL.md standard — into the directories coding agents read:
  `.claude/skills/` and `.agents/skills/` by default (between them, Claude
  Code, Codex, Cursor, OpenCode and Gemini CLI), or `--for
  claude,codex,cursor,opencode,gemini,agents,all`, `--global`, `--dir`,
  `--only`, `--force`, `--dry-run`; `list` and `paths` subcommands. The
  suite: `melchizedek` (where the syndicates are, what each costs, run one,
  delegate a task from a coding agent), `melchizedek-author`,
  `melchizedek-serve`, `melchizedek-memory`, `melchizedek-models`,
  `melchizedek-scribe`. `skills` joins `files`; engine: `lib/skills.ts`.
- **Starter pack: `scribe.yaml`, The Scribe.** A Gemini syndicate that
  writes one document from a technical brief and audits it against the
  brief through a JSON-schema leaf (the Auditor) before returning it.
  `npm run syndicate:scribe`. The skills suite above was written with it,
  one brief per skill.

## 0.12.0 — 2026-09-23

- **`melchizedek-doctor`: which keys do I need?** A third bin (and
  `npm run doctor`) reads every syndicate YAML the loader can see, resolves
  each agent's model to its provider under the current `.env`, and prints
  one table — agent, model, provider, which declared server-side tools the
  path keeps or drops, and whether the path is funded — with one verdict
  per syndicate and the variables that would unlock the most. Read-only:
  nothing is sent, nothing is written, no key value is printed. `--json`,
  `--check`. Engine: `lib/doctor.ts`.
- **The gateway fallback (`lib/models/gatewayLlm.ts`, `lib/models/gateway.ts`).**
  `MODEL_GATEWAY=vercel|openrouter` + `MODEL_GATEWAY_API_KEY` serve any
  cloud model id whose direct key is ABSENT through that gateway's
  OpenAI-compatible endpoint. Direct adapters stay canonical: a present
  provider key always wins, Ollama never routes through a gateway, and a
  BYOK `X-API-Key` on the A2A server never selects it. Attribution stays
  with the upstream provider (`llm.provider`); the transport is recorded
  separately (`llm.transport = gateway:<id>`). Optional dials:
  `MODEL_GATEWAY_BASE_URL` (self-hosted proxy), `MODEL_GATEWAY_MODEL_MAP`
  (wire-name overrides). `registerAvailableProviders()` registers the
  stand-in for uncovered providers; `providerStatuses()` gains
  `transport` and `gateway`; `resolveModel()` applies the same rule.
- **Capability report (`lib/models/capabilities.ts`).** `describeCapabilities`
  states, per agent and on the RESOLVED path, which server-side tool
  sentinels (`web_search`, `google_search`, `x_search`,
  `collections_search`) run natively and which are dropped. The compiler
  logs one `capability ·` line per affected agent; the chat-completions
  base records `llm.transport` and `llm.capability.dropped` on the span.
  New exports from the package root: `describeCapabilities`,
  `capabilitySummary`, `planTransport`, `gatewayConfig`, `gatewayProblem`,
  `gatewayUsable`, `GATEWAYS`, `GatewayLlm`.
- **Starter pack: `# tier:` headers.** Every example opens with `keyless`,
  a single provider (`gemini`, `anthropic`), or `multi-provider`; the
  doctor checks the claim against the models.

## 0.11.0 — 2026-09-20

- **`x_api_search`: the X channel without a Grok dependency.** A new
  client-side tool (`lib/tools/xApiSearchTool.ts`, registered in
  `TOOL_MAP`) searches X's last seven days through the X API v2 recent
  search and transcribes every PHOTO attached to a post through a Gemini
  vision pass, pasted beneath the post. It runs on any provider and needs
  `X_BEARER_TOKEN` (a read-only app token) plus the Gemini key the engine
  already uses; without the token it reports itself unavailable to the
  agent instead of failing the turn. The starter pack's `augustin.yaml`
  moves its XResearcher onto it (`gemini-3.8-flash` + `x_api_search` +
  `web_extract`), so the fact-checking arbiter no longer requires
  `XAI_API_KEY`. `x_search` stays registered for grok-* agents that want
  xAI's semantic ranker. Dials, all environment: `X_API_IMAGE_MAX`
  (photos read per page, default 8), `X_API_MAX_RESULTS` (page ceiling,
  default 50), `X_API_VISION_MODEL` (default `gemini-3.8-flash`).

## 0.10.0 — 2026-09-09

- **Post-answer guards.** A syndicate YAML may now carry an optional
  `guards:` list of guard NAMES, run after the answering turn and before
  the reply is published. A guard receives the final text plus every
  tool-result text of that turn and returns the text to ship along with
  notes for the `[STATUS]` stream; it rewrites in place rather than
  re-asking the model. Three shape changes to the published surface:

  - `SyndicateYamlConfig` (`./loadSyndicate`) gains `guards?: string[]`.
    Optional, so every existing config still typechecks.
  - `./loadSyndicate` gains `collectGuards(config, loadNested?)`, which
    returns the union of guard names declared by a syndicate **and by
    every syndicate it nests through `yaml_reference:`**. Read guards
    with this rather than off `config.guards`: a guard belongs to the
    syndicate that declared it, not to the position it occupies in a
    graph, and reading the top-level field alone silently dropped a
    nested syndicate's guards.
  - A new `lib/guards/index.ts` publishes the `Guard` / `GuardResult`
    interfaces and `resolveGuards(names, onUnknown?)`. The registry ships
    EMPTY — the guards this deployment runs are domain modules that stay
    private, the same arrangement `lib/toolRegistry.ts` uses. Register
    your own by adding it to that file's `GUARD_MAP`; an unregistered
    name warns and is skipped rather than failing the run.

  `config/agents/syndicateSchema.yaml` documents the field. No bin
  changes; no existing export changes shape.

- **`lib/tools/mcpServe.ts` (new, internal).** The express/SSE scaffold
  behind `npm run mcp:wiki` — `serveContracts({ name, label, port,
  contracts })` — extracted from three byte-identical copies that had
  begun to drift on error signalling and on whether they read `.env`.
  Not in the exports map and not a bin, but it now ships because
  `scripts/wiki/mcp_server.ts` imports it. Behaviour change for MCP
  clients: a failed tool call is returned with the spec's `isError`
  flag set instead of as an ordinary successful result, so a client can
  tell "the tool answered" from "the tool failed".

## 0.9.6 — 2026-09-02

- **`web_extract` joins the public tool registry.** The tool's source
  (`lib/tools/webExtractTool.ts`) has shipped in the package since
  2026-08-09, but the sanitized `lib/toolRegistry.ts` never mapped the
  YAML name, so `augustin.yaml`'s two researchers logged an unknown-tool
  warning and ruled from search snippets. Declaring `web_extract` in a
  syndicate now resolves to the client-side page reader on every
  provider, local Ollama included. Additive: no export, bin, or starter
  file changes shape.

## 0.9.5 — 2026-09-02

- **The default production Gemini is now `gemini-3.8-flash`.** Two
  exported constants change VALUE (not shape): `MEMORY_EXTRACTION_MODEL`
  and `WIKI_AGENT_MODEL` in `lib/config.ts`, plus the internal
  `VISION_MODEL` behind `inspect_image`. Every starter-pack syndicate
  that shipped on `gemini-3.7-flash` now ships on `gemini-3.8-flash`.
  The cheap tier is untouched: `DEFAULT_GEMINI_MODEL` stays
  `gemini-3.1-flash-lite`, and `ares` / `model_zoo` keep their flash-lite
  pins. Nothing in the exports map or the two bins changes.

  The id was verified against the live endpoint before pinning:
  `models/gemini-3.8-flash` publishes exactly 3.7's envelope —
  1,048,576 input, 65,536 output, `thinking: true`, identical
  `supportedGenerationMethods` — so no `maxOutputTokens` in any shipped
  YAML changes and none is an over-ask.

  If you pin a model explicitly in your own YAML, nothing changes for
  you. If you rely on the defaults and want the old behaviour, set
  `WIKI_AGENT_MODEL=gemini-3.7-flash` (env) or pin `model:` in your
  syndicate.

## 0.9.4 — 2026-09-02

- **Thinking and replies stream live.** The OpenAI-compatible adapter
  (Ollama, xAI) now honours ADK's `stream` flag instead of ignoring it:
  it sends `stream: true`, parses the SSE frames, and yields each
  reasoning and text delta as a display-only partial. `melchizedek-chat`
  runs with `streamingMode: SSE`, so a local qwen3 turn shows its
  scratchpad token by token from ~1.5s rather than dumping the whole
  turn after ~15s. `CHAT_STREAMING=false` restores one-block output —
  useful when piping a transcript or for structured-output agents.
  Reasoning is read from a discrete `reasoning` / `reasoning_content`
  delta field where the provider sends one (Ollama does), and otherwise
  from inline `<think>` tags via a new exported `ThinkStreamSplitter`,
  which tracks block state across frames so a tag split mid-delta
  ("<thi" + "nk>") is not mistaken for reply text.
- **Fix: a streamed Claude turn no longer vanishes from session
  history.** ADK's runner persists only NON-partial events, and the
  Claude streaming path built its final response with the text omitted,
  so a reply would render on screen and leave no record — the next turn
  saw no assistant message. The final response now carries the full
  text; printers skip text on a `turnComplete` event whose partials they
  already rendered. This path was unreachable before this release, since
  nothing requested SSE.
- **Chat is silent about telemetry.** `melchizedek-chat` and every
  `syndicate:*` script no longer print `[OTEL_SPAN_JSON]` lines; set
  `OTEL_CONSOLE_SPANS=true` (shell or `.env`) to see them, and
  `OTEL_CONSOLE_SPANS=false` to silence them in other scripts. In-process
  span listeners and the Supabase sink are unaffected either way, so no
  telemetry is lost.

## 0.9.3 — 2026-08-22

- **`outputSchema` is enforced on every provider, not just Gemini** —
  the Claude adapter now carries an agent's `outputSchema` as a forced
  tool call (`tool_choice` on a synthetic `structured_output` tool whose
  `input_schema` is the schema) and turns the validated `tool_use` block
  back into JSON text, so the keys arrive as declared instead of drifting
  (`"grade"` for `"correctness"`); the OpenAI adapter sends
  `json_schema` with `strict: true` over a schema where every object
  forbids extra properties and requires all of its own
  (`toStrictJsonSchema`), which the API previously rejected; the
  OpenAI-compatible adapter (xAI) does the same, while Ollama keeps
  `json_object`. Anything that reads structured fields by name — critic
  loops, plan-dispatch routers on non-Gemini models, LLM judges — now
  works across providers.
- **Engine additions behind the A2A server**: the shared YAML→ADK compiler
  (`lib/compile.ts`), provenance stamps (`lib/observability/lineage.ts`),
  embeddings (`lib/observability/embeddings.ts`), the three-tier
  observability ledger in `db/telemetry.sql` with identity and
  provenance on every span, and `scripts/telemetry_admin.ts`. New
  optional dependency `@opentelemetry/exporter-trace-otlp-http` for
  `OTEL_EXPORTER_OTLP_ENDPOINT`.

## 0.9.2 — 2026-08-20

- **The starter pack gains Augustin** —
  `config/agents/examples/augustin.yaml`, a fact-checking arbiter of
  world events: a grok X-sweep researcher and a Gemini web-verification
  researcher under a tool-free Arbiter that writes a conversational
  lead plus sourced bullet facts. Multi-provider (needs `XAI_API_KEY`
  and `GOOGLE_GENAI_API_KEY`); `npm run syndicate:augustin` in a clone.
  The pattern is taught as a standalone lesson in the curriculum.

## 0.9.1 — 2026-08-19

- **Fix: `melchizedek-serve` actually starts.** The run-as-main guard
  compared `import.meta.url` to argv[1] literally; through the npm bin
  symlink they never match, so the 0.9.0 bin imported everything and
  exited silently. The guard now realpaths argv[1]. `melchizedek-chat`
  was unaffected.
- `melchizedek-serve` without an argument now explains itself when no
  `syndicate.yaml` exists (name your syndicate: `melchizedek-serve
  <name>.yaml`) instead of failing with a bare ENOENT.
- QUICKSTART gains §7, the package-consumer path (docs ship in the
  tarball, so they ride this release).

## 0.9.0 — 2026-08-19

First packaged release (pre-1.0: the API may still move; 1.0.0 lands
after the first external consumer migration).

- The engine is installable: `npm install melchizedek-agents` ships
  compiled JS + type declarations for `lib/` (`loadSyndicate`, the model
  registry, the tool registry, memory/session/persistence/observability,
  the wiki engine) behind an explicit subpath exports map.
- `loadSyndicate` accepts `agentsDir` (or the `MELCHIZEDEK_AGENTS_DIR`
  env var) so your syndicates live in **your** repo; default remains
  `<cwd>/config/agents`. The path jail applies relative to whichever
  root is configured.
- Two bins: `melchizedek-serve` (the A2A server) and `melchizedek-chat`
  (the interactive syndicate CLI).
- The starter pack ships in the package: `config/agents/examples/*.yaml`
  plus `syndicateSchema.yaml` — copy them out, they are teaching
  material, not wiring.
- `@google/adk` is a peer dependency: your app owns the ADK version.
