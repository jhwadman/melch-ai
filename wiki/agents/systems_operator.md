---
type: syndicate
title: Systems Operator
description: The Systems Operator syndicate.
tags:
  - syndicate
generated:
  by: process:wiki-build
  at: 2026-11-19
sources:
  - resource: config/agents/templates/systems_operator.yaml
---

# Systems Operator

<!-- wiki:fill slot="charter" -->
Systems Operator puts an agent in front of your own systems (orders, tickets, inventory, a CRM, an internal API) without writing a tool into this repo. Your systems publish their operations as an MCP server. The Systems subagent declares that server in `mcp_server_url` and the operations it may use in `mcp_tools`; at startup the framework asks the server for its tools and wraps the named ones (`lib/tools/mcpToolFactory.ts`). Any other operation the server lists is not exposed. When the server is unreachable, or does not list an operation that `require_approval` names, every turn fails and nothing runs, a question included ([ADR 0175](/decisions/0175-a-gated-mcp-tool-needs-its-server.md)); the error names the operation, in the server's log and not in the A2A reply. `MCP_BEARER_TOKENS` sends a bearer token only to its exact host and only over https, and loopback or private addresses need `ALLOW_PRIVATE_MCP=true`. An OAuth-protected server is declared on Systems with `mcp_auth: { oauth2 }` (the template carries a commented client-credentials block; [ADR 0112](/decisions/0112-oauth-grants-declared-beside-the-tool.md)). The authorization-code form, each person's own token, works on Systems too: a person who has not connected gets an authorization link and the turn pauses, and their next message after the grant resumes Systems' call ([ADR 0118](/decisions/0118-skill-scripts-and-oauth-consent-inside-delegated-subagents.md)). It also needs an operator allowlist ([ADR 0114](/decisions/0114-oauth-tokens-go-only-to-hosts-the-operator-binds.md)). `npm run doctor` lists the tool as needing a grant.

The safety shape is read, plan, confirm, approve, write. The engine holds the gate: each write operation is in Systems' `require_approval`, so the turn pauses `input-required` with the exact call, and it runs only when the caller approves it ([ADR 0028](/decisions/0028-approval-gates.md), [ADR 0110](/decisions/0110-pauses-inside-delegated-subagents-reach-the-turn.md)). Writes are asked for one at a time, so a plan of three is three approvals; a rejected one does not run, and Systems is told to stop there. Whoever answers on the conversation is the approver.

The plan sits on top of the gate, in the instructions, so a person sees the whole change before the first approval. A QUESTION gets a read and an answer. A CHANGE gets a read and a PLAN, one line per call, and no write in that turn. On the next turn's "confirm", the Operator reads the records again. If anything the plan rested on has moved, it writes nothing and proposes a new plan; otherwise Systems makes exactly the planned calls. Any other message while a plan is pending cancels it. Both agents know the write operations from the `write_operations` variable, which names the same operations as `require_approval`. Memory is `session-only`, so a plan survives until the next turn.

Try it against the demo catalog: run `npm run mcp:demo`, then `ALLOW_PRIVATE_MCP=true npm run chat:syndicate -- --syndicate systems_operator`. Serve it with `npm run start:a2a` at `/systems_operator/a2a/rest/v1/message:send`, with `A2A_SERVER_SECRET` as the callers' bearer token. To adopt it, set `systems_mcp_url` to your server, name every operation Systems may use in `mcp_tools`, and name every one that changes data in both `require_approval` and `write_operations`. A write in `mcp_tools` that `require_approval` leaves out runs without an approval. `tests/templateApprovals.test.ts` runs the shipped file against an MCP server: a write waits, a rejected one never runs, a read never waits.
<!-- /wiki:fill -->

<!-- wiki:generated section="composition" source="config/agents/templates/systems_operator.yaml" -->
- memory: `session-only` · max_steps: 16
- orchestrator: **Operator** (`gemini-4-hydrogen`)

| Subagent | Model | Tools | MCP |
|---|---|---|---|
| Systems | `gemini-4-hydrogen` | — | `mcp_server_url` |
<!-- /wiki:generated -->
