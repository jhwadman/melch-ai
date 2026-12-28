---
type: subsystem
title: The entry command (melchizedek-agents)
description: "npx melchizedek-agents is the one command a coding agent or a person starts from: connect installs the skills, a melchizedek MCP entry per agent and the AGENTS.md block into the project; run is a one-shot chat with JSON output and exit codes; validate checks agent files with no key; the other subcommands run the existing bins in-process."
tags:
  - operations
  - setup
  - packaging
generated:
  by: claude-code/claude-opus-5-5
  at: 2026-11-30
sources:
  - resource: scripts/cli.ts
  - resource: lib/connect.ts
  - resource: scripts/validate.ts
  - resource: lib/authoring.ts
  - resource: scripts/syndicate_chat.ts
  - resource: tests/cli.test.ts
  - resource: tests/connect.test.ts
  - resource: tests/chatCli.test.ts
  - resource: tests/validateCli.test.ts
---

# The entry command (melchizedek-agents)

The package has twelve bins. `melchizedek-agents` (`scripts/cli.ts`) is the one named for the package, so `npx melchizedek-agents <subcommand>` needs no `-p` and no install ([ADR 0169](/decisions/0169-one-entry-bin-dispatches-by-import.md)). `--help` or no argument lists the subcommands and exits 0; an unknown one exits 2.

## Dispatch

The bin names `melchizedek-setup`, `melchizedek-serve` and the rest exist only once the package is installed in a project: with nothing installed, `npx melchizedek-<name>` asks the registry for a package of that name, which is not this one. So every command the package prints or ships for a person with nothing installed goes through `npx melchizedek-agents`: the onboarding guides' package form (`lib/onboarding.ts`, and `ONBOARDING.md` generated from it), the onboarding skills, the `AGENTS.md` block `connect` writes, `.env.example`, the README, and `init`'s closing hints (`nextSteps` in `scripts/init.ts`: `npx melchizedek-agents doctor`, `run <name> -- "Hello"` and `serve <name>.yaml` when the script runs under `node_modules`, the npm scripts in a clone). A bin with no subcommand, `melchizedek-codemod` and `melchizedek-mcp` in an MCP client's launch line, is named with the package: `npx -y -p melchizedek-agents melchizedek-<name>`.

| Subcommand | Runs |
|---|---|
| `connect` | `lib/connect.ts` (below) |
| `init` | `scripts/init.ts` (`melchizedek-init`) |
| `validate` | `scripts/validate.ts` (below) |
| `run <agent> …` | `scripts/syndicate_chat.ts` as `melchizedek-chat --syndicate <agent> …` |
| `doctor`, `serve`, `mcp`, `skills`, `db`, `registry`, `setup` | `melchizedek-doctor`, `-serve`, `-mcp`, `-skills`, `-db`, `-registry`, `-setup` |

The dispatcher sets `process.argv` to `[node, <the script's real path>, ...rest]` and then imports the script, resolved beside itself with its own extension (`.ts` in a clone, `.js` in `dist/`). That runs both kinds of script: those that run on import (`syndicate_chat.ts`, `doctor.ts`) and those guarded by an is-main check on the realpath of `argv[1]`. It prints nothing on a dispatch, since `mcp` owns stdout, and leaves the exit to the script.

`syndicate_chat.ts` ends a one-shot run by setting `process.exitCode` and leaving nothing open, so output and ledger rows still being written are not cut off. An open [MCP connection](/protocols/mcp.md) keeps the process alive, so the run calls `closeMcpConnections()` last, after memory ingestion; the interactive chat calls it when its prompt closes, unless a turn is still running. `tests/chatCli.test.ts` runs both against a server that holds its stream open.

## connect

`connect` writes, inside the working directory only:

- the [agent skills](/operations/agent-skills.md) into `.claude/skills/` and `.agents/skills/`, as `melchizedek-skills install` does by default, which between them every agent below reads;
- a `melchizedek` MCP server entry, launched as `npx -y -p melchizedek-agents melchizedek-mcp` (the [MCP server](/protocols/mcp-server.md), run from the project), in each chosen agent's project config;
- the `AGENTS.md` pointer block (`writeAgentsMdPointer`).

| `--for` | File | Entry |
|---|---|---|
| `claude` | `.mcp.json` | `mcpServers.melchizedek = { command: "npx", args }` |
| `codex` | `.codex/config.toml` | `[mcp_servers.melchizedek]` with `command` and `args` |
| `antigravity` | `.agents/mcp_config.json` | `mcpServers.melchizedek` |
| `opencode` | `opencode.json` | `mcp.servers.melchizedek = { type: "local", command: [...] }` |
| `cursor` | `.cursor/mcp.json` | `mcpServers.melchizedek` |
| `gemini` | `.gemini/settings.json` | `mcpServers.melchizedek` |

The default is the first four. A JSON config is parsed, merged and written back with two-space indentation; its other servers and keys stay. An identical `melchizedek` entry is `unchanged`; a different one is skipped unless `--force`; a file that does not parse, or whose root or servers map is not an object, is left alone and reported. `.codex/config.toml` is text, with no TOML parser: created when absent, the block appended when no line reads exactly `[mcp_servers.melchizedek]` (trimmed), and skipped, even under `--force`, when one does. Skills follow the installer's rule: a differing file is skipped unless `--force`. Nothing is written through a symlink (`O_NOFOLLOW` on the file, the real path of its folder checked against the project's), and no key, `.env` or network is touched.

Flags: `--for <list>`, `--no-mcp`, `--no-agents-md`, `--dry-run` (writes nothing, prints `would write <path>`, exits 0), `--force`. Output is one line per path, `wrote <path>`, `unchanged <path>` or `skipped <path>: <reason>`, then the sentence to say to the agent. It exits 1 only when nothing could be written, 2 on a usage error. `connect(opts)` returns `{ wrote, unchanged, skipped: [{ path, reason }] }` with paths relative to the project; it is not in the exports map.

## run

`run <agent>` is the chat bin, whose flags a coding agent can read. Before anything loads, arguments before a bare `--` are flags (`--syndicate`, `--bind`, `--bindings`, `--json`, `--session`, `--chatgpt-signin`, `--help`); another one starting `--` exits 2 naming it, and everything after `--` is the message. `--help` prints the usage and exits 0.

`--json` is one-shot only (no message exits 2). It sends every console line to stderr and prints one object on stdout: `{ status, text, session_id, approval?, input?, consent?, error?: { code, message }, usage? }`, each field as `runSyndicateTurn` returns it, `status` unchanged. A failure before any turn prints `{ status: "failed", error }` with `MISSING_KEY` (the provider key names), `NOT_FOUND`, `INVALID_CONFIG`, `LOAD_FAILED` or `STARTUP_FAILED`; a turn that throws prints `TURN_ERROR`. A one-shot run, with or without `--json`, exits 0 on `completed`, 2 on `input-required`, 1 otherwise and on a missing key.

`--session <id>` (the MCP surface's session-id pattern) continues a stored session; the turn creates it when it is not stored yet. It needs Supabase sessions, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` with `memory_system` `session-only` or `long-term`, and exits 2 saying so when sessions are in memory.

## validate

`validate [file|dir] [--json]` (`scripts/validate.ts` over `lib/authoring.ts`, which the MCP tool `melch_validate` shares) checks agent files with no environment and no model call: the YAML parse, `validateSyndicateConfig` through `loadSyndicate`, and every nested `yaml_reference`, each problem worded as the validator words it, `path — message` (a nested file's problems prefixed `subagents[i].yaml_reference (<ref>) › `, a file that does not parse `(file) — does not parse: …`). Any problem exits 1.

The default is the root files of the agents folder (`resolveAgentsDir`), the schema document excluded; a missing folder is `{ files: [] }` and exit 0. A folder named means its root files; a file inside the agents folder resolves references there, any other file beside itself. `--json` prints `{ files: [{ file, ok, problems }] }` and nothing else on stdout.

Two warnings never fail a file: an MCP server url (`mcp_server_url` or `mcp_servers[].url`) on `127.0.0.1:7318` or `localhost:7318`, a server on that machine only, and an absolute `skills.dir`. They print under the file, on stderr under `--json`, with the loader's deprecation lines.
