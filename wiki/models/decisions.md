---
type: subsystem
title: Decisions
description: "Decision files (lib/decisions/): a YAML of typed questions a decision model answers with probabilities. The file's shape and limits, where it lives, what a run returns, when an answer is unsure, the Jev and Gemini Decision requests and their routes, the failures, and what the ledger holds."
tags:
  - models
  - contracts
generated:
  by: claude-code/claude-opus-5-5
  at: 2026-12-21
sources:
  - resource: lib/decisions/references.ts
  - resource: lib/workflow/decisionNode.ts
  - resource: lib/decisions/config.ts
  - resource: lib/decisions/providers.ts
  - resource: lib/decisions/run.ts
  - resource: lib/decisions/errors.ts
  - resource: lib/models/gateway.ts
  - resource: config/agents/examples/decisions/support_triage.yaml
  - resource: db/migrations/0029_gemini_decision_pricing.sql
  - resource: tests/decisions.test.ts
---

# Decisions

A decision model reads a text and answers typed questions with a probability for every option. It holds no conversation, calls no tool and writes no prose, so it is not an agent: a decision is a YAML file of its own, told apart by a top-level `decision_name` ([ADR 0174](/decisions/0174-decisions-are-their-own-file.md)). `melchizedek-agents/decisions` loads, checks and runs one.

## The file

| Key | Holds |
|---|---|
| `decision_name` | The display name. Required. |
| `description` | What it decides. |
| `model` | `jev-*` or `gemini-decision-*`. Required. |
| `context` | Standing guidance, sent before the input on every call. |
| `questions` | 1 to 100 questions by name. Required. |

A question has `ask`, an optional `min_confidence` (0 to 1), and a `type`:

| `type` | Takes | `value` |
|---|---|---|
| `yes_no` | `yes` and `no`, what each means: both or neither | `true` at a probability of 0.5 and above |
| `choice` | `options`, 2 to 255, each with its meaning | the option |
| `score` | `levels`, 2 to 10, lowest first | the most probable level, from 0; `mean` is the weighted mean |

The limits are the narrower of the two providers', so a file that loads is valid on either. A question may not be named `decision`, `input` or `route`, nor an option `unsure` or `default`. An unknown key is an error, and every problem is reported with its key path.

A decision file lives in `decisions/` under the agents folder, or under the shipped `examples/` and `templates/`. The A2A server, the MCP server, the authoring tools and the project scan read the YAML files at the agents root as syndicates and do not descend into it. `loadDecision` refuses a decision anywhere else, and reads through `readSyndicateFile`, so the path jail is the syndicate loader's. `examples/decisions/support_triage.yaml` is the shipped pattern, loaded as `decisions/support_triage.yaml`.

## A run

`runDecision(config, input, { signal?, apiKey? })` sends the context, a blank line and the input (a string, or an object as its JSON) with every question in one call. The result holds `answers` by question (`type`, `value`, `confidence`, `probabilities`, `mean`, `unsure`), the names of the `unsure` ones, `usage`, `latencyMs` and `transport`.

`confidence` is the provider's own figure for a choice or a score. For a yes/no it is the probability of the value given, computed by the engine, because Jev reports none. An answer is unsure when its question sets a `min_confidence` above its confidence; with none set, never. The two models' figures are not on one scale, so a threshold is checked again when `model:` changes.

## Routes

The transport rule is every provider's ([provider routing](/models/provider-routing.md)): a direct key wins unless the gateway is preferred, and a funded gateway stands in.

| Model | Direct | Through a gateway |
|---|---|---|
| `jev-*` | TypeSafe's System One, `TYPESAFE_API_KEY` ([Jev adapter](/models/jev-adapter.md)) | the gateway's System One route |
| `gemini-decision-*` | `https://generativelanguage.googleapis.com/v1beta/decisions`, `GOOGLE_GENAI_API_KEY` | the same route, as `google/<id>` |

Google's own request differs from System One in its text field (`input`), its auth header, its yes/no criteria (`true_description`, `false_description`) and its usage names, so `providers.ts` writes it separately, with `fetch` rather than `@google/genai`. With Vertex AI selected (`GEMINI_PLATFORM=vertex` or `GOOGLE_GENAI_USE_VERTEXAI`) a direct call is refused rather than sent to the Gemini API.

A `gemini-decision-*` id on an agent (`model`, `fallback_model` or `script.models`) is refused when the syndicate loads. A `jev-*` agent with an `output.schema` runs as the Jev adapter describes.

## In an orchestration

A workflow names a decision on a node (`decision: decisions/x.yaml`, `lib/workflow/decisionNode.ts`), and a script lists it in `script.decisions` and calls `decide(file, input)` ([script orchestration](/overview/script-orchestration.md)). `examples/support_desk.yaml` is the shipped pattern.

- **Loading.** `lib/decisions/references.ts` finds every reference and `resolveDecisions` loads and checks them when the workflow compiles, or before the script starts. The schema reads no other file, so it checks the shape only: a routing map after a decision needs `route_key` and an `unsure` or a `default` key. `resolveDecisions` then checks that the file asks that question, that each key is one of its answers, that no answer is left without a route when there is no `default`, and that no option is a number written with leading zeros, which the graph would read as another.
- **Input and output.** The node decides on the previous node's output, or the message after `START`. It outputs each question's `value`, the whole result under `decision`, and what it decided on under `input`: an agent node sees only its input, so without that field a routed agent would never read the message. `decide()` returns the same without `input` and `route`.
- **Routes.** With `route_key`, the node sets `route` to `unsure` when that question is, else to the value as text, and the graph's route step reads `route`. A map with no `unsure` key sends an unsure answer to its `default`.
- **The event.** One, shaped as a tool node's and named `decide`. Its response leaves `input` out, because a guard reads tool responses as evidence.
- **Whose key.** `CompileOptions.decisionKey` returns the caller's key for a model. The A2A server sets it by the rule its agents follow: a caller's key pays only for its own provider's models. An adopter's `resolveModel` returns an adapter, which a decision cannot use, so `credentials` and the caller's key decide there too. `createMcpServer` takes `decisionKey`.
- **Publishing.** `publishAgent` stores every decision the syndicate and its nested ones name in `bundled_decisions`, checks how each is used, and a published definition loads from there only. `configDigest` includes their content, so an edited decision changes the hash; a syndicate that names none keeps the hash it had. A running A2A server computes the hash once and reads a decision file on each turn, as it does a nested syndicate's, so restart it after an edit on disk.
- **Tools.** `melchizedek-agents validate` and `melch_validate` check the references, `init` copies the files with the syndicate, and the doctor lists every decision file with the key it needs.

## Failures

`DecisionError` has a `code`, `retryable` and, for an HTTP failure, `status`: `DECISION_BAD_FILE` (with `problems`), `DECISION_EMPTY_INPUT`, `DECISION_MISSING_KEY`, `DECISION_REFUSED` (the turn's step limit or its cancel, before the call), `DECISION_CANCELLED` (the caller's signal or the turn's cancel, during it), `DECISION_BLOCKED` (Google's safety filter), `DECISION_HTTP_ERROR`, `DECISION_UNREACHABLE`, `DECISION_BAD_ANSWER` (an answer that does not fit its question). Transient failures are retried by `fetchWithRetry` first. A message never carries a key.

## What the ledger holds

A decision is a `traceModelCall`: its tokens and cost are recorded, and inside a turn it counts against the turn's step limit. The span adds `decision.name`, `decision.hash` (the file's content) and `llm.transport`, never the input or the answers. A failed call records the provider's message, which may quote the input. `gemini-decision-2` is priced at $0.10 per million input tokens and nothing for output (migration 0029).

## What a live run confirmed, and what remains

Run on 2026-12-21 with the shipped example: `support_desk.yaml` sent a billing and a technical message to the right agent and asked the person about a vague one (0.53); `gemini-decision-2` direct and through Vercel AI Gateway, with the same probabilities on both, and `jev-latest` through Vercel. Reversing a yes/no question's two descriptions reversed Gemini's answer, so it reads them. Not run live: TypeSafe's own API with a direct key, OpenRouter's route, and a blocked input.
