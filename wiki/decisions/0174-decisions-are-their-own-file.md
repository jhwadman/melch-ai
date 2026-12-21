---
type: decision
title: "ADR 0174: A decision is its own file, not an agent"
description: "Decision models (Jev, Gemini Decision) run from a decision file of typed questions with its own loader and runner; Jev on an agent keeps working, a Gemini Decision model on an agent is refused."
tags:
  - decision
  - models
status: stable
generated:
  by: claude-code/claude-opus-5-5
  at: 2026-12-21
sources:
  - resource: lib/decisions/config.ts
  - resource: lib/decisions/run.ts
---

# ADR 0174: A decision is its own file, not an agent

**Decided (2026-12-21):** a decision model runs from a YAML file of its own, holding typed questions, a context and per-question confidence thresholds, through its own loader and runner. The first two providers are TypeSafe's Jev and Google's Gemini Decision. A `jev-*` agent keeps working, so published files do not break; a `gemini-decision-*` id on an agent is refused.

**Instead of:** a second decision adapter behind the agent contract (an agent's instruction, tools, reasoning and history mean nothing to these models, and the probabilities have no place in its answer); an `output.schema` as the only way to ask (it cannot hold a threshold, and hides the question in a description); a decision as a kind of syndicate (every surface that serves a syndicate would have to refuse it); one threshold for all models (their confidence figures are not on one scale).

**Supersedes:** [ADR 0144](/decisions/0144-typesafe-jev-decision-provider.md) (a `questions:` shape as provider-specific; two providers now share it)

**Open:** image, audio and video input; Gemini Decision on Vertex AI; the other decision models the gateways serve; `dispatch:` on a decision.

How it works: [Decisions](/models/decisions.md)
