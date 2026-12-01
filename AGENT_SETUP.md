# Set up melchizedek with your coding agent

A copy-paste path from zero to a running agent, written for the way
people actually work now: your coding agent (Claude Code, Codex,
Antigravity, Cursor, OpenCode, Gemini CLI — any of them) does the
machine steps, you do the human steps, and the seams between the two are
explicit.

The prompt below works in your own project folder, from the npm package,
with nothing cloned and nothing installed beforehand: `npx
melchizedek-agents` is the one command it starts from (melchizedek-agents
1.19.0 or newer). To work inside the framework's own repository, as a
contributor or to run every example from the course, use the clone path
in §5.

Repo: https://github.com/jhwadman/melch-ai
Course: https://lyceumagents.com/curriculum/
This file lives in both places and is identical in both.

---

## 1. The prompt — paste this to your coding agent

```text
Set up the melchizedek-agents framework in this project folder.

1. Check prerequisites: `node --version` must be 22.6 or newer. If it
   isn't, stop and tell me before doing anything else.
2. Connect this project: `npx melchizedek-agents connect`. It writes the
   melchizedek skills, a `melchizedek` MCP server entry for each coding
   agent, and a block in AGENTS.md, all inside this folder. Keep the
   lines it prints for your report.
3. Scaffold an agent: `npx melchizedek-agents init`. It copies a starter
   agent into config/agents/, sets its models to the provider whose key
   is already set (or keeps them as shipped when none is), and creates
   .env from the template. Do NOT put any values in it. Never ask me to
   paste API keys into this chat, never read keys from elsewhere on my
   machine, and never commit .env. If this folder is a git repository
   and .env is not ignored, tell me.
4. Check it: `npx melchizedek-agents doctor` reports, by variable name
   only, which keys the agent needs and whether it is ready;
   `npx melchizedek-agents validate` checks the agent files with no key
   and no model call. Run `npx melchizedek-agents setup --auto`: it
   reports which authentication level my environment is at, by variable
   name only. Follow the melchizedek-onboard skill to pick my level.
5. Report back with:
   - what you did, and every file connect and init wrote,
   - the agents in config/agents/ (one line each),
   - exactly which values I must fill into .env myself, by variable
     name, what each one unlocks, and which are optional (the doctor
     and the comments in .env say),
   - the exact command for my first run:
     npx melchizedek-agents run <agent> -- "<a first message>"
   - that you must be restarted to load the melchizedek MCP server.
Stop there. Do not start servers, do not configure Supabase, and do not
touch anything outside this project folder.
```

Why the guardrails in the prompt matter: keys belong in `.env`, entered
by your hands, never in a chat transcript — a pasted key lives in that
conversation's history forever. The stop-conditions keep the agent from
"helpfully" provisioning services you haven't decided to use yet.

`connect` writes the `melchizedek` MCP server entry into `.mcp.json`
(Claude Code), `.codex/config.toml` (Codex), `.agents/mcp_config.json`
(Antigravity) and `opencode.json` (OpenCode); a second run with `--for
cursor,gemini` adds Cursor and Gemini CLI, and `--dry-run` shows what it
would write. The
server runs the agents in `config/agents/` as MCP tools, and it lets your
coding agent validate an agent file (`melch_validate`) and read what an
agent needs (`melch_describe`).

## 2. Your steps — the parts that are yours on purpose

After the agent reports back:

1. **Optional — zero keys, fully local**: install Ollama
   (https://ollama.com) and run `ollama pull qwen3:8b`. With no key set,
   `init` keeps the starter agent on that local model, so
   `npx melchizedek-agents run conversational -- "Hello"` runs with an
   empty `.env`: nothing leaves your machine. This is the open-weight
   course path; the cloud agents below still want a key.
2. **Get a Gemini API key** (free): https://aistudio.google.com →
   create key → open `.env` in your editor and set
   `GOOGLE_GENAI_API_KEY`. This one key runs every cloud text syndicate
   in the starter pack. Then `npx melchizedek-agents init --provider
   gemini --force` moves the starter agent onto Gemini.
3. **Optional — persistent memory** (free, needed for the two memory
   syndicates): create a project at https://supabase.com, copy the
   Project URL and `service_role` key into `SUPABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY`, then run `npx melchizedek-agents db
   print`, paste its output into the Supabase SQL Editor and run it: it
   is every migration in order, then `db/hardening.sql`, which locks the
   tables away from Supabase's public API. (With `DATABASE_URL` set to the
   database's connection string and `psql` installed, `npx
   melchizedek-agents db apply` runs the same files.) Do the SQL steps
   yourself, so you know what your database holds.
4. **Optional — other cloud providers** (paid, usage-billed): each
   provider key unlocks its model-id family, and nothing requires any
   of them — set only what you'll declare in YAML:
   `ANTHROPIC_API_KEY` for `claude-*` (https://console.anthropic.com),
   `OPENAI_API_KEY` for `gpt-*` (https://platform.openai.com/api-keys),
   `XAI_API_KEY` for `grok-*` (https://console.x.ai),
   `MOONSHOT_API_KEY` for `kimi-*` (https://platform.moonshot.ai),
   `DEEPSEEK_API_KEY` for `deepseek-*` (https://platform.deepseek.com/api_keys),
   `TYPESAFE_API_KEY` for `jev-*` (https://console.typesafe.ai/keys; a decision
   model for classifier agents). Or one `MODEL_GATEWAY` + `MODEL_GATEWAY_API_KEY`
   (Vercel AI Gateway or OpenRouter) for every cloud id at once. Not sure which
   you need? `npx melchizedek-agents doctor` reads every agent and prints
   what is ready, what is blocked, and which variable unlocks what —
   read-only, no key value shown.
5. **Optional — one key instead of several**: `MODEL_GATEWAY=vercel` (or
   `openrouter`) plus `MODEL_GATEWAY_API_KEY` serves any cloud model id
   whose direct key is absent through that gateway. It is a fallback: a
   direct key set beside it always wins for its own provider, and adding
   one later restores that provider's native search. Through the gateway,
   Gemini grounding, Anthropic/OpenAI `web_search` and xAI `x_search` are
   lost — the doctor says so per agent.

## 3. First tests — meet the agents

`init --template <name>` copies any agent of the starter pack into
`config/agents/`; `init --list` names them all. Keyless, if you installed
Ollama:

```bash
npx melchizedek-agents init --template tutor      # one open-weight agent: name a topic or paste material, be taught
npx melchizedek-agents run tutor
npx melchizedek-agents init --template council    # advocate/skeptic council, all local
npx melchizedek-agents run council
```

With your Gemini key:

```bash
npx melchizedek-agents init --template syndicate  # Global Synthesis Council
npx melchizedek-agents run syndicate
```

Ask it something that needs current information; watch the orchestrator
delegate to its research subagent. Type `exit` to end. Then try another
personality, one shot (it answers and exits — this is also how you'll
script it; `--json` prints one object a program can read):

```bash
npx melchizedek-agents init --template critic     # drafter → critic confidence loop
npx melchizedek-agents run critic -- "In two sentences, why did the Library of Alexandria decline?"
```

If you configured Supabase, test the thing that makes this framework
worth keeping:

```bash
npx melchizedek-agents init --template patient_advocate
npx melchizedek-agents run patient_advocate   # long-term-memory patient advocate
# tell it a few facts, type exit — the session distills into records
npx melchizedek-agents run patient_advocate   # new session: it remembers
```

Correct a fact you told it in the second session, exit, and start a
third — the old record is superseded, not duplicated. That's the
structured memory pipeline working end to end.

The assistant's background worker, the MCP library demo and the direct
model call run in a clone (§5).

## 4. Integration — putting a syndicate inside your app

The A2A server turns any syndicate into a JSON-RPC HTTP endpoint your
application calls like any other API:

1. Generate a server secret yourself: `openssl rand -hex 32` → set
   `A2A_SERVER_SECRET` in `.env`.
2. `npx melchizedek-agents serve <agent>.yaml` — the endpoint speaks the
   open A2A protocol, publishes an agent card, and enforces bearer auth +
   rate limiting.
3. Every request carries `Authorization: Bearer <A2A_SERVER_SECRET>`
   and `X-User-Id: <your app's opaque user id>` — the id your backend
   assigns after authenticating its own user, never one the user
   chooses. That header is what keeps one user's sessions and memory out
   of another's. The server's own provider keys pay for inference. (To
   make callers fund their own, set `A2A_KEY_MODE=byok`; each request
   then also carries `X-API-Key`.) To give each calling backend its own
   token instead of the shared secret, set `A2A_AUTH=callers` and mint
   one per caller with `npx melchizedek-agents serve --new-caller <name>`; for
   your identity provider's JWTs, `A2A_AUTH=jwt` (DOCUMENTATION.md §6).
4. `demo/a2a_demo.mjs` (in the repository, and in the package) is a
   complete working client; `DOCUMENTATION.md` §6 is the HTTP reference,
   and `DELETE /memory` erases everything stored for a user — facts,
   transcripts and ledger rows — before you serve real people.

When you're ready, hand your coding agent a prompt shaped like this:

```text
My melchizedek-agents A2A server runs at <URL>. Read demo/a2a_demo.mjs
and DOCUMENTATION.md §A2A in the melch-ai repo, then wire my
app's <feature> to it: send each authenticated user's message via
message/send with the three required headers, stream or poll the reply,
and render it in <where>. The bearer secret and Gemini key come from my
app's server-side environment — never expose either to the browser, and
never send a request without X-User-Id set to our internal account id.
Write the integration, then show me a test I can run against a scratch
user id.
```

Deploying the server itself (Heroku, Fly, a VPS) needs `PUBLIC_URL` set
— at which point the server refuses to start without the bearer secret,
and until `A2A_AUTH`, `A2A_SERVED_AGENTS` and `A2A_TRUST_PROXY` are set
explicitly, by design. Install the database schema with `npx
melchizedek-agents db apply` (it ends with `db/hardening.sql`) before
real user data arrives, and read `DOCUMENTATION.md` §6 end to end, from
"Posture at boot" through "Deploying" and "Backups". The patient in
module 2.02's specimen would expect no less of you.

## 5. The clone path — for contributors and the examples

Everything above runs from the package in your own project. The
framework's repository is the place to change the engine itself, and it
carries what the package does not: the course's demos (the assistant's
background worker, the MCP library catalog, the direct model call), the
test suite, and an `npm run` alias for every example. Paste this to your
coding agent instead of §1's prompt:

```text
Set up the melchizedek-agents framework repository on this machine.

1. Check prerequisites: `node --version` must be 22.6 or newer. If it
   isn't, stop and tell me before doing anything else.
2. Clone and install:
     git clone https://github.com/jhwadman/melch-ai.git
     cd melch-ai
     npm install
3. Create my env file: `cp .env.example .env`. Do NOT put any values in
   it. Never ask me to paste API keys into this chat, never read keys
   from elsewhere on my machine, and never commit .env.
4. Run the offline test suite (`npm test`) and confirm every shipped
   syndicate compiles. Then run `npm run setup -- --auto`: it reports
   which authentication level my environment is at, by variable name
   only. Follow the melchizedek-onboard skill in skills/ to pick my level.
5. Read README.md and QUICKSTART.md. Then report back with:
   - what you did and the test results,
   - the list of available syndicates (one line each, from the README
     table),
   - exactly which values I must fill into .env myself, what each one
     unlocks, and which are optional (the comments in .env.example
     say),
   - the exact command I should run for my first conversation.
Stop there. Do not start servers, do not configure Supabase, and do not
touch anything outside the cloned directory.
```

§2's steps are the same in a clone, with `npm run doctor` for the doctor
and `npm run db -- print` for the schema. `npm run demo:models` sends one
prompt to every provider you've configured (plus the local model) and
prints per-request token/latency traces; unconfigured providers are
skipped. The examples run by their aliases:

```bash
npm run syndicate:assistant   # converse, summarize, keep a task list, queue background jobs
npm run assistant:worker      # (second terminal) runs the jobs the Assistant queues
npm run syndicate:tutor       # one open-weight agent: name a topic or paste material, be taught
npm run syndicate:council     # advocate/skeptic council, all local
npm run chat:syndicate        # default: Global Synthesis Council REPL
npm run syndicate:critic      # drafter → critic confidence loop
npm run syndicate:delegation  # router → specialists
npm run syndicate:image       # spec-first image generation + blind audit
npm run syndicate:advocate    # long-term-memory patient advocate
```

The floor of the whole framework — one model call, no syndicate, no
agent framework. `scripts/direct_call.ts` is the short block you'll copy
when a model call belongs inside your own code rather than behind a YAML:

```bash
npm run demo:direct -- "In one sentence: what is an agent?"
```

And an agent whose tools live on the far side of a protocol (set
`ALLOW_PRIVATE_MCP=true` in `.env` first, since the demo server runs on
localhost):

```bash
npm run mcp:demo              # terminal 1: a small MCP library catalog
npm run syndicate:librarian   # terminal 2: ask it to find and borrow a scroll
```

Watch the agent discover the catalog's tools at runtime, search it, and
write a borrow record back through MCP — fetching and modifying data it
was never compiled to know about. `npm run start:a2a -- <file>.yaml` is
§4's server. When a syndicate of yours deserves its own repository, the
package path above is the one to take; QUICKSTART §7 is the complete
recipe for using the engine as a typed dependency.
