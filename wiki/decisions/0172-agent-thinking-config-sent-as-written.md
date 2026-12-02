---
type: decision
title: "ADR 0172: An agent may write Gemini's thinking config, sent as written; it wins over reasoning"
description: "An agent states its reasoning with the provider-neutral `reasoning:` key or with its own `thinkingConfig:`, Gemini's payload sent unmapped; a file with both does not load, and a config built in code with both runs on the thinking config."
tags:
  - decision
  - models
  - agents
  - gemini
status: stable
generated:
  by: claude-code/claude-fable-5-2
  at: 2026-12-02
sources:
  - resource: lib/syndicateSchema.ts
  - resource: lib/compile.ts
  - resource: lib/models/contract.ts
  - resource: lib/models/geminiAdapter.ts
  - resource: lib/models/fallbackAdapter.ts
  - resource: lib/runtime/native/request.ts
  - resource: lib/runtime/native/step.ts
  - resource: lib/modelBase.ts
  - resource: tests/thinkingConfigKey.test.ts
---

# ADR 0172: An agent may write Gemini's thinking config, sent as written; it wins over reasoning

**Decided (2026-12-02, owner call):** An agent says how it reasons with one of two keys: `reasoning:`, the level the engine maps for any provider, or `thinkingConfig:` on the agent, Gemini's own payload, which reaches the API exactly as written. A file that sets both does not load. A config that reaches the compiler with both runs on the thinking config, and `reasoning` is ignored, where the compiler used to refuse it. The compiler applies the same order to the deprecated `generateContentConfig.thinkingConfig`, which keeps its mapped reading.

**Instead of:** `reasoning` alone, with the provider payload reachable only through the deprecated v1 block (an author could not choose `MINIMAL`, the dynamic budget or `includeThoughts`, and Gemini 4's `none` went as `LOW` unasked); un-deprecating `generateContentConfig` (brings back every Gemini-dialect key); sending the agent's payload through the neutral mapping (it would be `reasoning` under another name); `reasoning` winning in code (the general key overriding the specific one); keeping the compiler's refusal (a config built in code had no way to run); a loose payload that passes unknown fields (a misspelt field is dropped by the SDK and the model runs at its default, silently); accepting it on a model that is not Gemini's and translating it (then it is not the payload).

**Supersedes:** amends [ADR 0047](/decisions/0047-provider-neutral-reasoning-key.md) (one spelling per agent stays the loader's rule; the compiler's refusal of `reasoning` beside a thinking config becomes precedence) and [ADR 0115](/decisions/0115-yaml-schema-v2-provider-neutral-keys.md) (Gemini's dynamic budget has a v2 form)

**Open:** the same key for the other providers' payloads (Claude's `thinking` and `output_config.effort`, the Responses API's `reasoning`), which today are reachable only through `reasoning`; the override is said on `console.warn` once per agent and is not on the span; a script's per-call `reasoning` loses to `thinkingConfig` without a line, and still replaces the deprecated thinking config; a Gemini id served through a gateway gets the level the payload reads as, never the payload; the codemod still rewrites the v1 thinking config to `reasoning`, and leaves a budget of -1 in place where it could now write `thinkingConfig`; a new Gemini level or field needs an engine release before a file may name it.

How it works: [Gemini adapter](/models/gemini-adapter.md), [Model contract](/models/model-contract.md), [Native loop](/overview/native-loop.md)
