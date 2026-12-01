AUDIENCE: a software engineer reading the skills/ directory of the melchizedek-agents package or repository on GitHub.
KIND: a README for the skills/ directory.
PURPOSE: the reader knows what the suite is, what each skill does, and installs it into their coding agent with one command.

STRUCTURE (exact): an H1 `# Melchizedek agent skills`, then `##` sections in this order: "What this is", "The skills", "Install", "Where each agent reads skills", "How the prose was written".

FACTS:
What this is:
- A suite of thirteen Agent Skills (the open SKILL.md standard: one directory per skill, a SKILL.md with `name` and `description` frontmatter, optional supporting files) that teach a coding agent how to onboard a person from the credentials they have, and how to find, run, author, serve, call from an application, deploy, remember with, and write with Melchizedek syndicates. They ship in the npm package melchizedek-agents and in the public repository, in `skills/`.
The skills (name → what it teaches):
- `melchizedek` → the entry point: where the syndicates are, what each starter-pack file does and costs, the doctor, running one interactively or one shot (with JSON output), validating a file, and delegating a task from a coding agent.
- `melchizedek-author` → designing or editing a syndicate YAML: layout, keys, instruction anatomy, tools by name, the two constraints that break a file, offline validation.
- `melchizedek-serve` → the A2A server, securing and calling it, MCP tools for a subagent, serving your agents to a coding agent with melchizedek-mcp, serving your own tools over MCP.
- `melchizedek-integrate` → calling a served or deployed agent from your own application: the A2A JSON-RPC and REST routes, streaming, `RemoteA2AAgent`, the MCP route, the auth modes and per-caller tokens, and reading an agent's contract with `melch_describe`.
- `melchizedek-deploy` → running the server in production: the published image, the registry's versions and rollback, the database schema, the variables a public server refuses to start without.
- `melchizedek-memory` → Supabase sessions and long-term memory: modes, schema, tools, extraction rules, inspection, erasure.
- `melchizedek-models` → model ids and providers, keys, keyless Ollama, the gateway fallback, per-agent settings, the errors.
- `melchizedek-scribe` → writing documents from a brief with the Scribe syndicate.
- Five onboarding skills, written by hand rather than by the Scribe (they print their facts from `npx melchizedek-agents setup --level <id>`): `melchizedek-onboard` (triage to one of ten authentication levels), `melchizedek-onboard-local`, `melchizedek-onboard-keys`, `melchizedek-onboard-cloud`, `melchizedek-onboard-serve`.
- `--agents-md` also writes a pointer block into the project's `AGENTS.md`.
Install (five ways):
- One command, with nothing installed, in the project folder: `npx melchizedek-agents connect`. It writes the skills into `.claude/skills/` and `.agents/skills/` (the two locations that between them reach every agent in the table below), a `melchizedek` MCP server entry for Claude Code, Codex, Antigravity and OpenCode (`--for cursor,gemini` for Cursor and Gemini CLI), and a pointer block in `AGENTS.md`; `--dry-run` prints what it would write, `--no-mcp` and `--no-agents-md` leave those out. Restart the coding agent afterwards.
- As a plugin, skills and MCP server together: Claude Code, `claude plugin install melchizedek --marketplace jhwadman/melch-ai`; Antigravity, `agy plugin install https://github.com/jhwadman/melch-ai`.
- From the package, skills only, into this project's `.claude/skills/` and `.agents/skills/` (the two locations that between them reach Claude Code, Codex, Antigravity, Cursor, OpenCode and Gemini CLI): `npx melchizedek-skills install` after `npm install melchizedek-agents`. `--for <targets>` picks platforms from `claude, agents, codex, antigravity, cursor, opencode, gemini, all`; `--global` writes the home-directory locations instead; `--dir <path>` writes one explicit directory; `--only <names>` installs a subset; `--force` overwrites a file that differs; `--dry-run` prints without writing. `npx melchizedek-agents skills paths` prints the locations; `npx melchizedek-agents skills list` prints the skills. In a clone: `npm run skills:install -- <same flags>`.
- With the skills CLI from the public repository: `npx skills add jhwadman/melch-ai` lists the skills and installs the ones you choose into the agents you choose.
- By hand: copy any `skills/<name>/` directory into a location from the table below.
- The installer copies files from the package's own `skills/` directory, follows no symlinks, writes nothing outside the chosen directories, and leaves a file that already exists with different content alone unless `--force` is given.
Where each agent reads skills (project location; global location):
- Claude Code: `.claude/skills/`; `~/.claude/skills/`
- Codex: `.agents/skills/`; `~/.agents/skills/`
- Antigravity: `.agents/skills/`; `~/.gemini/config/skills/`
- Cursor: `.cursor/skills/` or `.agents/skills/`; `~/.cursor/skills/` or `~/.agents/skills/`
- OpenCode: `.opencode/skills/`, `.claude/skills/` or `.agents/skills/`; `~/.config/opencode/skills/`, `~/.claude/skills/` or `~/.agents/skills/`
- Gemini CLI: `.gemini/skills/` or `.agents/skills/`; `~/.gemini/skills/` or `~/.agents/skills/`
How the prose was written:
- Each SKILL.md body was written by the Scribe syndicate (`config/agents/examples/scribe.yaml`, a Gemini agent that writes a document from a technical brief and audits it against the brief) from one brief per skill, then reviewed by a person. The briefs live in the repository's `skill-briefs/` directory and do not ship in the package. The briefs carry the facts; the Scribe carries the voice. To change a skill, change the facts and rerun (the melchizedek-scribe skill).
- License: MIT, with the package.

IDENTIFIERS (verbatim): npx melchizedek-agents connect, --no-mcp, --no-agents-md, claude plugin install melchizedek --marketplace jhwadman/melch-ai, agy plugin install https://github.com/jhwadman/melch-ai, melchizedek-integrate, melchizedek-deploy, skills/, melchizedek-agents, npx melchizedek-skills install, --for, --global, --dir, --only, --force, --dry-run, npx melchizedek-agents skills paths, npx melchizedek-agents skills list, npm run skills:install, npx skills add jhwadman/melch-ai, .claude/skills/, .agents/skills/, .cursor/skills/, .opencode/skills/, .gemini/skills/, ~/.agents/skills/, ~/.gemini/config/skills/, ~/.config/opencode/skills/, config/agents/examples/scribe.yaml, skill-briefs/
LIMITS: under 120 lines. The skills and the locations are lists or a table. Commands in fenced bash blocks.
