---
type: decision
title: "ADR 0165: melchizedek-init rebases the copy onto the provider whose key is set"
description: "init picks a base from the keys present (gemini, anthropic, openai, xai, then the other hosted tiers; a gateway key alone is gemini), reads a local Ollama model as the light tier, moves only Gemini and local models, and keeps the file as shipped with no key."
tags:
  - decision
  - models
  - onboarding
status: stable
generated:
  by: claude-code/claude-opus-5-5
  at: 2026-11-30
sources:
  - resource: scripts/init.ts
  - resource: lib/modelBase.ts
  - resource: lib/modelTiers.ts
---

# ADR 0165: melchizedek-init rebases the copy onto the provider whose key is set

**Decided (2026-11-30):** `melchizedek-init` moves the copied file onto a provider by tier, chosen by `--provider` or, by default, from the first key set in a fixed order (a gateway key alone counts as Gemini); with no key, or `--provider ollama`, the file stays as shipped. A local `ollama/…` model is read as the light tier, and only Gemini and local models move; `--model` sets every agent to one id instead and cannot be combined with `--provider`. The tier table and the rebasing are the engine's own modules, public at `./modelTiers` and `./modelBase`; the auto choice stays inside `init`.

**Instead of:** keeping the scaffold as shipped and telling the person which line to edit; reading a local model as the standard tier; moving every tiered model (`from: 'any'`), which would undo files that name other providers on purpose; picking Ollama when no key is set; a public auto resolver

**Open:** `--model` names a setting the new model refuses rather than removing it

How it works: [Model tiers and rebasing a file](/models/model-tiers.md#melchizedek-init-on-the-key-a-person-has)
