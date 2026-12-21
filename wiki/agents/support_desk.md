---
type: syndicate
title: Support Desk
description: The Support Desk syndicate.
tags:
  - syndicate
generated:
  by: process:wiki-build
  at: 2026-12-21
sources:
  - resource: config/agents/examples/support_desk.yaml
---

# Support Desk

<!-- wiki:fill slot="charter" -->
_TODO(fill): why this syndicate exists, what it does well, and when to run it — from the YAML header comment and the orchestrator instruction_
<!-- /wiki:fill -->

<!-- wiki:generated section="composition" source="config/agents/examples/support_desk.yaml" -->
- memory: `internal-only` · max_steps: 8
- orchestrator: **FrontDesk** (`gemini-3.5-flash-lite`)
- workflow (a graph; the orchestrator is a node):
  - `START → Triage → { billing: Billing, technical: Technical, unsure: Clarify, default: FrontDesk }`
  - `Clarify → FrontDesk`
- nodes:
  - **Triage**: decision "decisions/support_triage.yaml" · route_key, retry, timeout
  - **Clarify**: ask_user "Is this about a charge or an invoice, something that is not working, or something else?"

| Subagent | Model | Tools | MCP |
|---|---|---|---|
| Billing | `gemini-3.5-flash-lite` | — | — |
| Technical | `gemini-3.5-flash-lite` | — | — |
<!-- /wiki:generated -->
