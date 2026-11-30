---
type: decision
title: "ADR 0169: One bin named for the package runs the others in-process"
description: "melchizedek-agents dispatches a subcommand by setting process.argv and importing the existing bin's script, connect writes only inside the project, and the MCP authoring tools are on over stdio and opt-in over HTTP."
tags:
  - decision
  - packaging
  - mcp
status: stable
generated:
  by: claude-code/claude-opus-5-5
  at: 2026-11-30
sources:
  - resource: scripts/cli.ts
  - resource: lib/connect.ts
  - resource: lib/authoring.ts
  - resource: scripts/mcp_server.ts
---

# ADR 0169: One bin named for the package runs the others in-process

**Decided (2026-11-30):** a twelfth bin, `melchizedek-agents`, maps each subcommand to an existing bin's script and imports it after setting `process.argv`, so `npx melchizedek-agents <subcommand>` works with nothing installed and the eleven bins stay as they are. `connect` writes only inside the current project and merges into each agent's own project config rather than replacing it. `melch_validate` and `melch_describe` are on by default over stdio, where the caller is the person's own agent, and only with `--authoring` over HTTP, where the caller may be anyone the bearer admits.

**Instead of:** spawning a child process per subcommand (a second Node start, signals and stdio to forward); moving every bin's body into exported functions first; writing user-level agent configs from `connect`; authoring tools on everywhere, or a separate authoring server

**Open:** whether `connect` should report an identical Codex block `unchanged` rather than `skipped` (it has no TOML parser); whether `validate --json` should carry the portability warnings in its object rather than on stderr

How it works: [The entry command](/operations/entry-command.md), [MCP server](/protocols/mcp-server.md#the-tools)
