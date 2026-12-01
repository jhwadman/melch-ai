---
type: decision
title: "ADR 0165: X search is the engine's own X API tool, with its pictures read"
description: "x_api_search is a client-side function tool over X API v2 recent search, with each attached photo transcribed; the Grok-side x_search sentinel is not used for the X channel."
tags:
  - decision
  - tools
  - x
status: stable
generated:
  by: claude-code/claude-haiku-5-5
  at: 2026-11-24
sources:
  - resource: lib/tools/xApiSearchTool.ts
---

# ADR 0165: X search is the engine's own X API tool, with its pictures read

**Decided (by 2026-09-20):** the X channel is `x_api_search`, a client-side function tool over X API v2 recent search. Each post comes back verbatim with handle, date, metrics and URL, and each attached photo is transcribed by a Gemini vision pass and pasted beneath its post. It needs a read-only `X_BEARER_TOKEN`, not an XAI key, and it does not force a `grok-*` model on the agent.

**Instead of:** the Grok-side `x_search` sentinel, which runs only on `grok-*` models, is a fuzzy relevance ranker with no completeness guarantee, and hands the agent post text alone. The measurement behind the choice: on 2026-09-20, 58% of a day's judged posts carried a picture, and the pictures that mattered were primary sources.

How it works: [Web tools](/tools/web-tools.md)
