---
type: model-provider
title: Model tiers and rebasing a file
description: "lib/modelTiers.ts names, per provider, the id a light, standard or strong agent runs on; lib/modelBase.ts moves an agent file onto another provider by tier, editing the model lines in place. melchizedek-init --provider and --model use them so a scaffold runs on the key a person has."
tags:
  - models
  - routing
  - onboarding
generated:
  by: claude-code/claude-opus-5-5
  at: 2026-11-30
sources:
  - resource: lib/modelTiers.ts
  - resource: lib/modelBase.ts
  - resource: scripts/init.ts
  - resource: tests/modelTiers.test.ts
  - resource: tests/modelBase.test.ts
  - resource: tests/modelBaseResolve.test.ts
  - resource: tests/init.test.ts
---

# Model tiers and rebasing a file

The shipped templates and examples are written on Gemini. A person who has only an Anthropic or OpenAI key needs the same file on their provider, and the engine moves it there by **tier**: every agent's model is read as light, standard or strong, and written as the other provider's id for that tier.

## The tier table

`lib/modelTiers.ts` (exported at `melchizedek-agents/modelTiers`) holds `MODEL_TIERS`: for each base (gemini, anthropic, openai, xai, moonshot, deepseek, ollama) and each tier, the id the tier writes and every id read as that tier. A base is a provider a file can move onto; TypeSafe's Jev is a decision model and is not one. Ollama has no fixed ids: its tiers are whichever installed model the caller passes, and an `ollama/…` id has no tier.

- `tierOf(id)` gives the base and tier an id is read as, or null for an id the table does not name.
- `modelFor(base, tier, local?)` gives the id a tier writes; on Ollama it is the installed model, or null.
- `providerOfModel(id)` is `providerForModel` from the [prefix table](/models/provider-routing.md); the tier table holds no prefix rule of its own.
- `TIER_UNPRICED` names written ids with no `model_pricing` row yet; they cost $0 in the ledger and budgets until one exists.

`tests/modelTiers.test.ts` holds the table to its rules: every id routes to its base through the prefix table, every written id has a price row in `db/migrations/` or is named unpriced, an id is read as one tier only, and a tier read from a written id writes the same id back.

## Rebasing a file

`lib/modelBase.ts` (exported at `melchizedek-agents/modelBase`) is pure: no files, no network, no environment.

- `rebase(text, base, { local?, from? })` edits the YAML text at the parsed model scalars' source positions, so comments, key order, quoting and every byte it does not report stay. It moves each agent's `model`, `fallback_model`, `context.summary_model`, the root `memory_extraction_model` and `script.models`; a `model:` line inside an instruction is prose and never moves. By default only Gemini models move, so a file that names other providers on purpose (`model_zoo`, `claude`, `classifier`) keeps them; `from: 'any'` moves every tiered model. An agent with `code_execution` or its own `thinkingConfig` ([ADR 0172](/decisions/0172-agent-thinking-config-sent-as-written.md)) stays on Gemini. The result lists each line changed, each model kept and why, each tool renamed or removed, each line range removed, and notes for the person.
- With the model go the settings the new model refuses or does not use (`fitSampling`, with `samplingFate` giving each model's rule): Claude and OpenAI's reasoning models take no temperature or top_p, Gemini 3 and later ignore temperature, Moonshot refuses any temperature but 1, and so on. A whole emptied block goes; a setting in a flow mapping is left with a note.
- Off Gemini, `google_search` becomes `web_search` and `url_context` becomes `web_extract`, or is removed when its replacement is already listed. A file that still needs a Gemini key afterwards says why (`needsGemini`: code execution, an agent's own `thinkingConfig`, image generation, or a model kept on Gemini).
- `basesOf(text)` names the providers a file's model lines route to.

`tests/modelBase.test.ts` rebases every shipped template and example onto every base and checks that each still validates, that no line it does not report changed, and that instructions never move.

## melchizedek-init on the key a person has

`melchizedek-init` (`scripts/init.ts`) loads `.env` first (`loadEnv`, the project's file before the clone's), so a key in the project's `.env` counts. Then:

- **`--provider auto`**, the default, picks the first of gemini, anthropic, openai, xai, then the remaining hosted rows of the tier table in order (moonshot, deepseek), whose own key variable is set (`PROVIDERS[...].keyEnv`, with `GEMINI_API_KEY` beside Gemini's), read through the credential source; a blank or `.env.example` placeholder value does not count. A `MODEL_GATEWAY_API_KEY` with no provider key counts as gemini. With neither, the file is kept as shipped. Ollama and TypeSafe are never picked. `autoBase(env)` returns the base and the variable that decided it.
- **`--provider <name>`** names the base. `--provider ollama` keeps the file as shipped; an unknown name exits 2 with the usage line.
- Moving a file onto a base reads any local `ollama/…` model as the **light** tier first (the default `conversational` template runs on `ollama/qwen3:8b`), then rebases with the default `from`, so only Gemini models and those local ones move.
- **`--model <id>`** sets every agent's own `model` in the copied files to that one id, and names any setting the model refuses or does not use, for the person to remove.
- `--provider` with `--model` exits 2 with the usage line.
- A template's nested files (`yaml_reference`) are copied and moved the same way.

`init` prints the provider it chose and why, naming the variable and never its value (`chooseProvider`), and how many model lines each file had rewritten.
