# Melchizedek agent skills

## What this is

This directory contains thirteen Agent Skills in the open SKILL.md standard: one directory per skill, a `SKILL.md` file with `name` and `description` frontmatter, and optional supporting files. They teach a coding agent how to onboard a person from available credentials, and how to find, run, author, serve, call from an application, deploy, remember with, and write with Melchizedek syndicates. They ship in the `melchizedek-agents` npm package and in the public repository under `skills/`.

## The skills

- `melchizedek`: the entry point covering where the syndicates are, what each starter-pack file does and costs, the doctor, running a syndicate interactively or one shot with JSON output, validating a file, and delegating a task from a coding agent.
- `melchizedek-author`: designing or editing a syndicate YAML, covering layout, keys, instruction anatomy, tools by name, the two constraints that break a file, and offline validation.
- `melchizedek-serve`: the A2A server, securing and calling it, MCP tools for a subagent, serving your agents to a coding agent with `melchizedek-mcp`, and serving your own tools over MCP.
- `melchizedek-integrate`: calling a served or deployed agent from your own application, covering the A2A JSON-RPC and REST routes, streaming, `RemoteA2AAgent`, the MCP route, auth modes and per-caller tokens, and reading an agent's contract with `melch_describe`.
- `melchizedek-deploy`: running the server in production, covering the published image, the registry's versions and rollback, the database schema, and the variables a public server refuses to start without.
- `melchizedek-memory`: Supabase sessions and long-term memory, covering modes, schema, tools, extraction rules, inspection, and erasure.
- `melchizedek-models`: model ids and providers, keys, keyless Ollama, the gateway fallback, per-agent settings, and errors.
- `melchizedek-scribe`: writing documents from a brief with the Scribe syndicate.

Five hand-written onboarding skills print their facts from this command:

```bash
npx melchizedek-agents setup --level <id>
```

- `melchizedek-onboard`: triages the user to one of ten authentication levels.
- `melchizedek-onboard-local`
- `melchizedek-onboard-keys`
- `melchizedek-onboard-cloud`
- `melchizedek-onboard-serve`

## Install

Run one command in your project folder with nothing installed:

```bash
npx melchizedek-agents connect
```

It writes the skills into `.claude/skills/` and `.agents/skills/`, adds a `melchizedek` MCP server entry for Claude Code, Codex, Antigravity, and OpenCode (`--for cursor,gemini` targets Cursor and Gemini CLI), and writes a pointer block in `AGENTS.md`. Pass `--dry-run` to preview writes, or pass `--no-mcp` and `--no-agents-md` to omit those outputs. Restart your coding agent afterwards.

To install skills and the MCP server together as a plugin, run the command for your agent:

```bash
claude plugin install melchizedek --marketplace jhwadman/melch-ai
agy plugin install https://github.com/jhwadman/melch-ai
```

To install only the skills from the package into `.claude/skills/` and `.agents/skills/`, install `melchizedek-agents` first and run:

```bash
npm install melchizedek-agents
npx melchizedek-skills install
```

In a repository clone, run the script with `--` before any flags:

```bash
npm run skills:install -- <flags>
```

Available flags: `--for` (platforms from `claude, agents, codex, antigravity, cursor, opencode, gemini, all`), `--global` (writes home-directory locations), `--dir` (writes one explicit directory), `--only` (installs a subset), `--force` (overwrites differing files), `--dry-run` (prints without writing), and `--agents-md` (also writes a pointer block into the project's `AGENTS.md`). Two helper commands inspect targets and skills:

```bash
npx melchizedek-agents skills paths
npx melchizedek-agents skills list
```

To install chosen skills from the public repository with the skills CLI, run:

```bash
npx skills add jhwadman/melch-ai
```

To install by hand, copy any `skills/<name>/` directory into a location from the table below. The installer copies files from the package's `skills/` directory, follows no symlinks, writes nothing outside the chosen directories, and leaves existing differing files alone unless you pass `--force`.

## Where each agent reads skills

| Agent | Project location | Global location |
| --- | --- | --- |
| Claude Code | `.claude/skills/` | `~/.claude/skills/` |
| Codex | `.agents/skills/` | `~/.agents/skills/` |
| Antigravity | `.agents/skills/` | `~/.gemini/config/skills/` |
| Cursor | `.cursor/skills/` or `.agents/skills/` | `~/.cursor/skills/` or `~/.agents/skills/` |
| OpenCode | `.opencode/skills/`, `.claude/skills/`, or `.agents/skills/` | `~/.config/opencode/skills/`, `~/.claude/skills/`, or `~/.agents/skills/` |
| Gemini CLI | `.gemini/skills/` or `.agents/skills/` | `~/.gemini/skills/` or `~/.agents/skills/` |

## How the prose was written

The Scribe syndicate (`config/agents/examples/scribe.yaml`, a Gemini agent that writes a document from a technical brief and audits it against the brief) wrote each `SKILL.md` body from one brief per skill, and a person reviewed the output. The briefs live in `skill-briefs/` in the repository and do not ship in the package. To change a skill, edit its brief and rerun `melchizedek-scribe`. The package ships these skills under the MIT license.
