---
type: decision
title: "ADR 0175: An agent with a gated MCP tool does not run without its server"
description: "The systems_operator and support_triage templates gate their writes in the engine, and accept that a turn fails while the MCP server is unreachable, instead of running with no tools."
tags:
  - decision
  - tools
  - protocols
status: stable
generated:
  by: claude-code/claude-opus-5-6
  at: 2026-12-27
sources:
  - resource: lib/compile.ts
  - resource: config/agents/templates/systems_operator.yaml
  - resource: config/agents/templates/support_triage.yaml
---

# ADR 0175: An agent with a gated MCP tool does not run without its server

**Decided (2026-12-27):** The `systems_operator` and `support_triage` templates put every write under `require_approval`. A gate that finds no tool still refuses to compile, so an agent that gates an MCP tool fails its turn while that server is unreachable. The plan and the "confirm" stay in the instructions, on top of the gate.

**Instead of:** excusing a gate whose server gave no listing, so the agent runs with no tools and says so (it loosens a safety check, and an approval answered while the server is down would be spent on a call that cannot run); leaving the confirmation to the instructions alone; the gate in place of the plan (a person would approve the first call without seeing the rest)
**Open:** excusing the gate when the server is down, if a template must answer without its server; an approver separate from the caller ([ADR 0041](/decisions/0041-tool-vendors-get-least-privilege.md))

How it works: [MCP](/protocols/mcp.md)
