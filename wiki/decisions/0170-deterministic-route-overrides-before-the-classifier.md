---
type: decision
title: "ADR 0170: Deterministic route overrides run before the classifier"
description: "A dispatch route can be pinned by a regex over what a message contains, evaluated before the model classifier; it is never used for topic guesses."
tags:
  - decision
  - dispatch
status: stable
generated:
  by: claude-code/claude-haiku-5-5
  at: 2026-11-24
sources:
  - resource: lib/dispatch.ts
---

# ADR 0170: Deterministic route overrides run before the classifier

**Decided (after the 2026-08-15 misroutes):** a route is pinned before the classifier runs when a fact in the message decides it, such as an x.com link that only one specialist can open. An override is a pattern match on what the text contains. It is never a judgment about the topic, and a misapplied override is treated as worse than a misroute. An override that is invalid or names an undeclared subagent is skipped with a warning, so normal classification still answers.

**Instead of:** leaving every route to the classifier. On 2026-08-15 a flash-lite classifier saw an analysis request in a message carrying an x.com link and chose a route that could not open the post, twice, although the routing rule already said otherwise. Prompt text competes with the rest of the message; a regex does not.

How it works: [Script orchestration](/overview/script-orchestration.md)
