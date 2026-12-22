---
type: overview
title: Melchizedek
description: A headless multi-agent orchestration framework on its own agent loop — YAML-defined syndicates, multi-provider model optionality, Postgres or Supabase persistence and memory, MCP and A2A interop.
tags:
  - overview
generated:
  by: claude-code/claude-fable-5
  at: 2026-07-26
sources:
  - resource: README.md
  - resource: DOCUMENTATION.md
---

# Melchizedek

Melchizedek is a headless agent-orchestration framework that runs its agents on its own [native loop](/overview/native-loop.md), the one runtime; Google ADK is not a dependency ([ADR 0107](/decisions/0107-release-1-0-0-removes-adk.md)). An agent team — a **syndicate** — is one YAML file: an orchestrator, its subagents, their models, tools, and instructions. The framework loads that file, resolves every declared capability, and runs the team in a terminal REPL, behind an HTTP API, or inside another application.

Its parts, each documented in this bundle:

- [Architecture](/overview/architecture.md) — how the pieces fit, and why the work is divided among subagents at all.
- [Syndicates](/agents/) — one document per agent team, generated from the YAML truth.
- [Tool contracts](/tools/tool-contracts.md) — define a tool once (zod), serve it to agents and MCP clients alike; see the [tool layer](/tools/).
- [Provider routing](/models/provider-routing.md) — `model:` strings route across Gemini, Claude, GPT, Grok, Kimi, DeepSeek, Jev, a gateway and local Ollama; availability follows API keys.
- [Memory](/memory/architecture.md) — session transcripts distilled into supersedable facts with hybrid vector recall, on the [canonical schema](/memory/schema.md).
- [MCP](/protocols/mcp.md) and [A2A](/protocols/a2a.md) — reaching tools outward and serving agents outward.
- [Operations](/operations/) — [setup paths](/operations/setup.md) and [failure modes](/operations/failure-modes.md).
- [The agent-skills suite](/operations/agent-skills.md) — thirteen SKILL.md skills, shipped in the package and installable as a plugin in Claude Code and Antigravity, that teach a coding agent to find, run, author, serve and remember with syndicates; written by [the Scribe](/agents/scribe.md) from briefs.

This repository is the source of the engine and of the npm package `melchizedek-agents`, which ships the compiled engine, command-line bins (`melchizedek-agents`, the entry command, and `melchizedek-serve`, `-mcp`, `-chat`, `-doctor`, `-skills`, `-worker`, `-db`, `-registry`, `-init`, `-setup`, `-codemod`), the starter-pack and template syndicates, the database migrations and the skills suite.

This bundle is itself a subsystem: an [OKF knowledge bundle](/meta/wiki-system.md) built and gardened by the framework's own tools.
