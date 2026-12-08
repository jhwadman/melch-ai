---
type: subsystem
title: Native loop
description: "The native runtime's agent loop (lib/runtime/native/): runAgentLoop repeats one model step, runs the answer's tool calls and stores their results as ADK stored them, until the answer is final, a subagent tool running the subagent as its own child loop, and with `context:` compacting the history before a step as ADK did. Each step builds the request ADK's runtime would have sent for the same agent and session, calls the adapter under the turn's controls inside one llm.request span, and stores the answer as the event ADK would have stored. What the request holds, how the history is projected, how calls run, how a subagent runs, what a stopped or paused run records, how a granted OAuth consent, an answered approval or a question resumes, and what the loop returns. runSyndicateTurn runs every turn on it, the engine's only runtime (MELCHIZEDEK_RUNTIME=adk is refused, ADR 0107), with agents compileNative builds from the compiled AgentSpec, and refuses what it does not run before any model call."
tags:
  - runtime
  - models
  - overview
generated:
  by: claude-code/claude-opus-5-5
  at: 2026-10-15
sources:
  - resource: lib/runtime/native/request.ts
  - resource: lib/runtime/native/history.ts
  - resource: lib/runtime/native/step.ts
  - resource: lib/runtime/native/agentLoop.ts
  - resource: lib/runtime/native/tempState.ts
  - resource: lib/runtime/nativeTurn.ts
  - resource: lib/runtime/runtimeFlag.ts
  - resource: lib/compileNative.ts
  - resource: lib/runtime/native/delegate.ts
  - resource: lib/runtime/native/interrupts.ts
  - resource: tests/delegatedPauses.test.ts
  - resource: tests/nestedPauses.test.ts
  - resource: tests/delegatedScriptsConsent.test.ts
  - resource: tests/workflowNodeConsent.test.ts
  - resource: lib/runtime/native/selfCorrection.ts
  - resource: lib/runtime/credentials.ts
  - resource: tests/oauthConsent.test.ts
  - resource: tests/nativeStep.test.ts
  - resource: tests/nativeLoop.test.ts
  - resource: tests/nativeTurn.test.ts
  - resource: tests/nativeDelegate.test.ts
  - resource: tests/parallelDelegation.test.ts
  - resource: tests/agentEvents.test.ts
  - resource: lib/runtime/native/telemetry.ts
  - resource: tests/nativeLedger.test.ts
  - resource: tests/traceOff.test.ts
  - resource: lib/runtime/turnControl.ts
  - resource: tests/helpers/adkReference.ts
  - resource: lib/runtime/native/taskMode.ts
  - resource: tests/execution.test.ts
  - resource: lib/runtime/native/interrupts.ts
  - resource: tests/nativeApprovals.test.ts
  - resource: lib/runtime/questions.ts
  - resource: tests/nativeQuestions.test.ts
  - resource: lib/runtime/native/compaction.ts
  - resource: tests/compaction.test.ts
  - resource: lib/runtime/valueDepth.ts
  - resource: lib/compile.ts
  - resource: tests/nativeFuzz.test.ts
---

# Native loop

The native runtime is the engine's own agent loop and its only runtime ([ADR 0045](/decisions/0045-own-runtime-behind-the-seam.md)). It lives in `lib/runtime/native/`, and `runSyndicateTurn` runs every turn on it; Google ADK is not a dependency, and `MELCHIZEDEK_RUNTIME=adk` or a turn's `runtime: 'adk'` is refused with `RuntimeRemovedError` ([the runtime flag](#the-runtime-flag), [ADR 0107](/decisions/0107-release-1-0-0-removes-adk.md)). For one agent, `runAgentLoop` in `lib/runtime/native/agentLoop.ts` runs a **model step** (`runModelStep`, `lib/runtime/native/step.ts`: build the request, call the adapter, record the answer), runs the answer's tool calls, stores their results, and steps again until the answer is final.

Every piece matches what ADK's runtime did, so a session ADK wrote before 1.0.0 is one the loop continues, and a session the loop writes is the JSON ADK would have stored ([ADR 0066](/decisions/0066-native-step-sends-the-adk-request.md), [ADR 0071](/decisions/0071-native-loop-runs-calls-as-adk-stores-them.md), [ADR 0074](/decisions/0074-native-delegation-runs-a-child-loop-as-agent-tool-does.md)). These suites hold it there, each against ADK's side as recorded in `tests/fixtures/adk-reference/` ([ADK's recorded side](#adks-recorded-side)), with scripted adapters:

- `tests/nativeStep.test.ts` rebuilds each call on the native step from the session as it stood before the call. The adapter must be handed the request ADK's model was handed, and the store must hold ADK's recorded event.
- `tests/nativeLoop.test.ts` runs conversations through `runAgentLoop`: every single-agent case of the boundary suite (`tests/syndicateTurn.test.ts`) and the loop's own cases. The store must hold ADK's recorded events, ids and times aside, and `onTextDelta` must get the same deltas.
- `tests/nativeLedger.test.ts` runs conversations with tracing on and hands the run's spans to the ledger exporter. `adk_turns`, `adk_telemetry` and `adk_payloads` must hold ADK's recorded rows (see [the spans](#the-spans)).
- `tests/execution.test.ts` does the same for `code_execution: gemini` and `mode: task` ([ADR 0033](/decisions/0033-context-task-code.md)): ADK's recorded results, stored events and requests, and a task-mode node's events as ADK's workflow stored them.
- `tests/nativeApprovals.test.ts` runs two-turn approval conversations the same way: a gated call opens the approval, the next message answers it. The store must hold ADK's recorded events and the gated tool must run as often. It also resumes an approval ADK stored (the session fixtures) on the loop.
- `tests/nativeDelegate.test.ts` does the same for delegation: the boundary suite's delegation cases, a nested syndicate and the council example. Every session must hold ADK's recorded events (the caller's, and each subagent's own), and every model must be sent ADK's recorded requests.

What a hostile model, tool, message or store can do to the loop, what stops it and the test that proves it is [native loop security](/operations/native-loop-security.md); `tests/nativeFuzz.test.ts` fuzzes the loop and runs the forged answers through `runSyndicateTurn`.

## The agent

`NativeAgent` (`lib/runtime/native/request.ts`) is what a compiled agent gives a model request, in the engine form the loader writes (`toEngineAgent` in `lib/agentDialect.ts` folds the YAML's `sampling:`, `output:` and `tool_choice:` into `generateContentConfig` and `outputSchema`, [ADR 0115](/decisions/0115-yaml-schema-v2-provider-neutral-keys.md), [ADR 0117](/decisions/0117-tool-choice-and-effort-above-high-in-v2.md)): name, description, model id, instruction, `globalInstruction`, tools in list order, output schema, `generateContentConfig` (with `reasoning:` mapped in, as `withReasoning` maps it), `thinkingConfig` (the agent's own Gemini payload, [ADR 0173](/decisions/0173-agent-thinking-config-sent-as-written.md)), `includeContents`, `codeExecution`, `mode` (see [Task mode](#task-mode)), `context` (compaction, see [Compaction](#compaction)) and the transfer flags. A tool may be:

- an own Tool or a `defineTool` contract;
- a subagent tool (`subagentTool(agent)`, `lib/runtime/native/delegate.ts`), which runs another `NativeAgent`;
- an InstructionTool (few-shot examples, `preload_memory`);
- a NativeToolMarker ([server-side tools](/tools/tool-contracts.md));
- an own Toolset (the [skill harness](/tools/skill-harness.md)), expanded through its `getTools` before every request.

MCP and OpenAPI tools are own Tools too ([MCP](/protocols/mcp.md), [OpenAPI tools](/tools/openapi-tools.md)); `registerTool` refuses an ADK tool ([tool contracts](/tools/tool-contracts.md)).

`compileNative` (`lib/compileNative.ts`) builds it from the `AgentSpec` that `compileSpec` and `compileSubagentSpec` in `lib/compile.ts` make once per agent: tools resolved and gated, the skills index in the instruction, the model resolved once, the `generateContentConfig` built for that model. `tests/compile.test.ts` compiles a fixture and requires ADK's recorded first request. `tests/nativeStep.test.ts`, `tests/nativeLoop.test.ts` and `tests/geminiNativeTools.test.ts` build their agents with it.

## The request

`buildModelRequest(agent, ctx)` builds the `ModelRequest` in the order ADK built it:

1. **Config.** The agent's `generateContentConfig`. The output schema joins it when the agent lists no tools, or when every model the step may call (the agent's own and its `fallback_model`) takes a schema beside tools in one request, and never in `mode: task`. A model takes both where the capability matrix's `structured_output_with_tools` cell is supported for its generation (`outputSchemaBesideTools`, `lib/models/capabilities.ts`): Claude from Opus 4.8, Sonnet 5 and Haiku 5.5 on, every OpenAI id, and Gemini 2 and later on Vertex AI ([ADR 0109](/decisions/0109-structured-output-beside-tools.md)). That is how an orchestrator that delegates answers in its own schema. In `mode: task` the schema is `finish_task`'s parameters, and the Vertex AI rule alone (Gemini 2 and later) decides the `set_model_response` line. A config holding `tools`, `systemInstruction` or `responseSchema` is refused, as ADK's `LlmAgent` refused it.
2. **System prompt.** Each piece is joined to the last by a blank line:
   - the identity lines, unless the agent may transfer to no one (an output schema rules transfer out);
   - the root agent's global instruction, then the agent's instruction. A string has its `{key}` placeholders filled from session state: `{key?}` is optional, a placeholder naming no state key stays as written, and a required key that is absent fails the request. In a workflow node's run, the request's `workflowScope` (the node's input and the outputs stored so far) also fills `{x.field}` and `<x.field from Node>` as ADK's workflow instruction scope did ([Workflow agent node](/overview/workflow-agent-node.md#the-instruction));
   - the `set_model_response` line, when an output schema sits beside tools and step 1 left it out of the config (a path that cannot take both, or a fallback model's that cannot);
   - each stable tool's `instruction(ctx)` text, in the agent's tool order: the examples block, `load_memory`'s note. The skills index is already part of the instruction.

   A `volatile` InstructionTool's text (`preload_memory`'s facts for this message) goes in the request's `turnNotes` instead, in the same order, and each adapter places it after the history. The system prompt and the tool declarations are then the same bytes from one request of the agent to the next, which is the prefix every provider caches ([ADR 0151](/decisions/0151-a-stable-prefix-and-automatic-cache-control.md), `tests/promptPrefix.test.ts`). An instruction whose `{state_key}` placeholder changes between turns still changes the prefix; `scripts/context_report.ts` reads the ledger's cache-read share per step, which is where that shows.
3. **History.** `projectHistory` (`lib/runtime/native/history.ts`) projects the session's events as ADK's content processor did, then the [genai mapping](/models/model-contract.md) turns them into messages:
   - `includeContents: default` keeps the conversation. `none` keeps the current turn, from the latest message by the person or by another agent.
   - It skips events on another branch or in another isolation scope, empty ones, and the `adk_request_confirmation`, `adk_request_credential` and `adk_request_input` calls.
   - It retells another agent's turns to this one as a user message ("For context:", "[name] said: …").
   - A compaction summary stands in for the events it covers.
   - An old tool result over `mask_over_chars` goes as a recallable stub (see [Masking](#masking)).
   - It moves tool answers next to their calls, and strips the engine's own `adk-` call ids (ADK's spelling).

   With `code_execution: gemini`, code parts are read as fenced text, as ADK's code-execution processor read them.
4. **Tools.** These follow the agent's order, a toolset expanded through `getTools` against the session's state (so a loaded skill's tools appear):
   - client-side declarations go through `contractToolDeclaration`, one per name, the later object winning;
   - server-side tools go where ADK's runtime sent them: `web_search` on every provider, `url_context` and `google_search` on Gemini, `x_search` and `collections_search` on xAI, and `code_execution` first among Gemini's own;
   - `set_model_response` is added when step 2 asked for it, except in `mode: task`, where `finish_task` takes its place (see [Task mode](#task-mode));
   - self-correction's reflection tool, `adk_handle_model_error`, comes last when the step has a `correction` and the adapter declares it, as ADK's model class did (see [Self-correction](#self-correction)).
   After the tools, each own Tool's `contents` hook adds to the history in the same order: `load_skill_resource` shows a binary file it just answered for as inline data, as ADK's own tool did in its `processLlmRequest`. Nothing it adds is stored.
5. **The rest.** Tool choice, the output schema or JSON mode, reasoning and sampling, each read by the genai mapping's own reader (`llmRequestToModelRequest`). An agent with its own `thinkingConfig` puts it on the request as written, and `reasoning` is what that payload reads as (`reasoningOf`), whatever the config's reasoning fields say: a thinking config wins over `reasoning`. `withReasoning` (`lib/compile.ts`) applies the same order when it compiles a config built in code that sets both, where the loader's refusal never ran: the agent's `thinkingConfig`, else `generateContentConfig.thinkingConfig`, and `reasoning` is not mapped. It says so once per agent on `console.warn`. `reasoning` beside `generateContentConfig.reasoningEffort` alone is still refused. A script's per-call `reasoning` loses to the agent's `thinkingConfig` the same way. `stream` is `false` unless the caller streams, and `signal` is the turn's.

Not done by the step: resuming a node tool that paused on an input request, and `transfer_to_agent` (compiled syndicates delegate through tools).

## The call

The step is the adapter's caller, so it charges and traces ([ADR 0053](/decisions/0053-adapter-caller-charges-and-traces.md)). The call goes through `traceLlmGeneration` with the adapter's provider, the agent's model id and the request, so the step budget, the token charge and the `llm.request` span's attributes are the ones ADK's runs recorded. The adapter defaults to `resolveAdapter(agent.model)`, and a caller may hand it one leaf adapter.

The contract forbids an adapter to throw. A leaf that throws anyway is read as ADK read it. With a `redirect` hook (a `fallback_model`), a provider-side failure (`errorDecision`, `lib/models/errorResponse.ts`) is handed to the hook as a retryable failed final, so the fallback answers when nothing was produced yet. Any other thrown Error ends the step on the error event ADK's `LlmAgent.runAndHandleError` stored for it: code `UNKNOWN_ERROR`, or the `error.code` of a JSON error body, with the message, key-shaped text scrubbed. The turn then fails with that code instead of throwing. A throw that is not an Error, or one while the turn is stopping, is rethrown.

A stopped turn makes no call and no event. When the run's signal has aborted before the call, aborts during it, or the turn refuses the call (`STEP_LIMIT`), the step returns `stopped` with the turn's code and message (`CANCELED`, `DEADLINE_EXCEEDED`, `STEP_LIMIT`), and drops the response of an aborted run, as ADK did.

## The event

Each response becomes the event ADK stored for it. The base event is created before the call with the run's id, the agent as author and the branch. Each response is first held to the contract (`contractModelResponse`, [the model contract](/models/model-contract.md#the-response)): a part the contract does not allow is dropped, and a call's name, id and arguments are coerced. Mapped by the genai mapping (`modelResponseToLlmResponse`), it is merged into the base event, with a fresh id after the first. Then:

- a tool call with no id gets `adk-<uuid>`;
- a call to a long-running tool (`ask_user`) is listed in `longRunningToolIds`;
- a `set_model_response` call becomes its arguments as JSON text, with `skipSummarization`;
- an answer with no parts, no error and no usage makes no event;
- a Gemini adapter (`standsForAdkGemini`, the same test `declaresReflectionTool` reads) gets no `turnComplete` on its events, since ADK's own Gemini wrote none, so its events are the ones ADK stored, field for field ([ADR 0100](/decisions/0100-gemini-row-asserted-on-the-engine-adapter.md)).

With a `correction`, each response, partials included, passes through self-correction's model side first, after the fallback's redirect check. A retry may stand in its place, or the step may end on an `UNKNOWN_ERROR` event (see [Self-correction](#self-correction)).

A partial event goes to the caller's `onPartial` and is never stored. The caller's `beforeAppend` sees the final event just before it is stored through `SessionService.append`, which applies the store's rules ([sessions](/memory/sessions.md)).

## What a step returns

`ModelStepResult` holds:

- the request sent;
- the stored event and the adapter's final response;
- the answer's text and the thinking the partials showed (a final never holds thinking);
- the tool calls with their ids as stored, and the long-running ids among them;
- the error of a failed call (stored on the event as ADK stored it);
- `stopped`, for a turn that stopped;
- the client-side tools the request declared, by name;
- `redirected`, for a failure the caller's `redirect` hook took (a fallback answers it; nothing was stored).

A caller may also send the request under another model id (`model`): a fallback model answers the request built for the agent's own model.

## The loop

`runAgentLoop(agent, ctx)` is an async generator. `ctx` is what the step takes besides the agent and its adapter (session, store, run id, user content, branch, memory, `stream`, signal), plus `adapterFor`, the leaf adapter for a model id (default `resolveAdapter`), `log` for the fallback's notice, `selfCorrection`, the turn's self-correction (default: retries at their defaults), `taskNode`, which marks the run as a `mode: task` workflow node's (see [Task mode](#task-mode)), and `nodeStamp`, which a workflow agent node passes to write its output and node path on each event before it is stored, after the outputKey and task hooks ([Workflow agent node](/overview/workflow-agent-node.md)). The session already holds the run's user event. The loop yields each partial as it arrives, never stored, then each event as the store returned it, so `drainAgentStream` reads it as it read ADK's stream: streamed text reaches `onTextDelta`, and narration before a tool call is withdrawn with `onTextReset`.

Each step, after any compaction the agent's `context:` calls for (see [Compaction](#compaction)):

0. **A granted consent, then an answered approval.** Before the model step, the loop runs again the paused calls whose credential requests the latest user message answers (see [Consent](#consent)), then the pinned calls it approves or refuses (see [Approvals](#approvals)), and stores their responses.
1. **The model step.** With `fallback_model`, the step runs once per leaf adapter, by the fallback rules ([ADR 0044](/decisions/0044-fallback-model-and-circuit-breaker.md)). A retryable failure counts against the primary's circuit. When nothing was produced before it, the failure is not stored, and the fallback answers the same request under its own model id. An open circuit goes straight to the fallback.
2. **The calls.** The answer's calls run in parallel, each with its own state delta and actions, and their results are kept in call order:
   - a result that is not an object is wrapped `{ result }`, an array `{ results }`;
   - a result nested deeper than 64 levels answers `{ error: TOO_DEEP_RESULT }` in its place, since every later reader of the session recurses through it (`lib/runtime/valueDepth.ts`, [ADR 0101](/decisions/0101-native-loop-security-gate.md)); ADK kept it;
   - a call naming no declared tool answers `Function <name> is not found in the toolsDict.`;
   - a tool that throws answers `Error in tool '<name>': <message>`;
   - with tool retries on, those two answer with reflection guidance instead (see [Self-correction](#self-correction));
   - a tool that requires approval asks for it: `requestedToolConfirmations` under the call's id, `skipSummarization`, and the pending notice as its answer;
   - a long-running call (`ask_user`) with no result answers nothing; its actions, when it set any, make an event with no content;
   - a call that asked for an OAuth grant answers `CONSENT_TEXTS.pending`, whatever it returned or threw, and self-correction does not count it.

   A subagent tool runs the subagent as its own child loop (see [Delegation](#delegation)). An own Tool runs through `execute`. One call's response is its own event; several are merged into one, parts in call order, actions merged. Each call reads the state as the step left it, not the writes of another call in the same step.
   When the turn stopped while the calls ran, nothing is stored for them and the run ends `stopped`, as ADK dropped the response.
3. **A credential request or an approval request ends the run.** A call that asked for a grant (`requestedAuthConfigs`) gets an `adk_request_credential` call stored before the response, as ADK's `generateAuthEvent` wrote it, and the run ends `paused` on it after the response is stored. For an approval, in place of the response, the loop stores an `adk_request_confirmation` call: the original call and the confirmation as its arguments, an `adk-` id listed in `longRunningToolIds`, and the response's actions. The response itself is not stored, so a parallel call beside the gated one has no response.
4. **`outputKey`.** Each final event of the agent carries its text in `stateDelta` under the agent's `outputKey`, written before it is stored. With an output schema, the text is parsed and validated (`z.fromJSONSchema`), kept as text when it does not parse, and saved as parsed when it does not validate.
5. **Go on or stop.** The loop steps again unless the step's last event is final (`isFinal`, ADK's `isFinalResponse` rule, unless it is an empty metadata event after tool calls), the turn stopped the step, or the step stored nothing. A ceiling of 500 model calls, the one ADK had, applies when no turn control is lower.

The generator returns an `AgentLoopEnd`:

| `reason` | when | also |
|---|---|---|
| `final` | the last event is a final answer: text, a `set_model_response` answer, a response that skips summarization; or, in a task node's run, `finish_task`'s successful answer | `lastEvent`; `output`, a task node's output |
| `paused` | a call waits on a person: an `ask_user` call with no response, an approval request, or a credential request | `pending`, the waiting call ids |
| `error` | the last event carries a failed call's error, among them a model that thinks but never answers ([ADR 0027](/decisions/0027-thinking-without-answer-is-an-error.md)) | `lastEvent` |
| `stopped` | the turn stopped a step (cancel, deadline, `max_steps`); nothing was stored for it | `stop`, the turn's code and message |
| `empty` | the model answered nothing | |

## Masking

Most of a long conversation's input is tool results, each read once and resent on every step. The projection sends a result older than the verbatim tail (the last `keep_recent_events` projected events, default 6, the tail start moved back so no answer loses its call) and longer than `context.mask_over_chars` (default 1,000) as a stub, `{ masked: true, tool, ref, chars, head }`: the stored event's id, the original's length and its first 200 characters ([ADR 0152](/decisions/0152-old-tool-results-are-masked-and-recallable.md)). The call stays, so the model sees what it asked for; the stored event is untouched; a small result stays whole; another agent's masked result is retold as the stub. The tail slides one event per step, so the only cache miss is from the event that just left it.

On a request whose projection masked anything, the builder lists `recall_tool_result` (`lib/runtime/native/recall.ts`) and adds one fixed line to the system prompt. The tool is made per request, closed over that session's events and the agent's history scope: it returns the stored result, cut at the shared tool-result limit, for a ref whose event the agent's own projection would include, and `{ error: "No such result." }` for any other. It reads no network and no file. Its own results are never masked, so a recall cannot mint a new ref to recall; and an agent with an output schema and no tools of its own (a router) is not given the tool or the line, and reads the stubs' heads.

Masking is on for every agent on the loop; `context: { mask_over_chars: 0 }` turns it off for one. `tests/historyMasking.test.ts` covers the stub, the tail, the retelling, the scope rule and a turn in which the model reads a stub back.

## Compaction

Every agent on the loop compacts past a threshold ([ADR 0154](/decisions/0154-compaction-on-by-default-and-overflow-recovery.md)): `context.compact_after_tokens`, or by default 60% of its model's context window as `lib/models/contextWindow.ts` reads it from the model id (Ollama's from `OLLAMA_CONTEXT_LENGTH`, else 4,096; an unknown provider is assumed 100k). `compact_after_tokens: 0` never compacts; `context: off` turns compaction and masking off. The other keys are `keep_recent_events` and `summary_model` ([ADR 0033](/decisions/0033-context-task-code.md)). A compiler handed an adapter keeps the YAML's id on the agent (`modelId`) so the table reads the model the person named. The when and the stored event are ADK's `TokenBasedContextCompactor`'s, so a session ADK compacted reads on ([ADR 0078](/decisions/0078-native-compaction-ports-adk-compactor.md)); the summary is the engine's own ([ADR 0153](/decisions/0153-compaction-writes-a-sectioned-anchored-summary.md)). `lib/runtime/native/compaction.ts` holds both, and the loop calls `compactBeforeStep` before every step.

1. **When.** The active events are the latest compaction and what follows it, in the run's isolation scope. Three things must hold:
   - they hold more raw events than `keep_recent_events` (default 6);
   - the cut leaves something to summarize. It starts `keep_recent_events` from the end, and moves back while it would separate a call from its answer or two events of the same millisecond (the stored compaction covers events up to its `endTime`, so the later of a tied pair would be hidden);
   - the prompt size passes `compact_after_tokens`. The size is the latest active event's `usageMetadata.promptTokenCount`. When no active event carries one, it is the agent's projected history (text, and each call and answer as JSON) in characters, divided by 4 and rounded up.
2. **What.** The raw events before the cut, after the active compaction when there is one. The summary is anchored: the summarizer reads the previous summary and the newly cut span only, never the whole history again, and updates the summary rather than rewriting it.
3. **The call.** A system prompt that is the same every call (`SUMMARY_INSTRUCTION`): six sections as `## ` headings, every one present even when empty (Intent; Stated facts, values with their units and absolute dates; Decisions, and what each replaced; Artifacts, paths, URLs, ids and tool results with their handles; Open; Last state), the rules to keep every item still true, mark a superseded one "(superseded: …)", add nothing the events do not say, and stay under 1,200 words. One user message: the previous summary under `# Previous summary` when there is one, then `# New events` and, per event, `[Event i - Author: <author>]` with its text (thoughts aside), each tool call as `[called <tool> with <args JSON>]` and each result as `[<tool> returned: <text>]`, cut at 2,000 characters. No tools, not streamed, output capped at 2,048 tokens; a model that thinks high by default (Gemini 4, `thinksHighByDefault`) is asked for reasoning `low` under a cap of 8,192, since its thinking shares the cap. It goes to `summary_model`, or the agent's own model, through `adapterFor` with no fallback. Like the step, it runs through `traceLlmGeneration`: it counts toward `max_steps`, charges the turn, and opens an `llm.request` under `agent.invoke`, outside any `model.call`. A summary with no text, an error, or one past the budget by half again is not stored: the step runs uncompacted, the reason goes to the loop's log and to the agent span as a `compaction.skipped` event (`compaction.model`, `compaction.reason`), and the next step tries again. The turn never fails for its housekeeping.
4. **The event.** The compacted event ADK stored, field for field:
   - author `system`, no invocation id;
   - content `{ role: 'model', parts: [{ text }] }`;
   - `isCompacted: true`, `startTime` and `endTime` (the first and last summarized events' times), `compactedContent`, and `summaryFormat: 'sections/1'` (absent on one ADK wrote);
   - the run's isolation scope.

   The loop stores it and yields it before the step, so the step's request already reads `[Previous Context Summary]:` in place of the events up to `endTime`. The full history stays stored. A turn that stopped during the summary stores nothing. The event is not the run's `lastEvent`. In a workflow node's run, the event passes through `nodeStamp` before it is stored, as ADK's node runner stamped it; the outputKey, task and temp-state hooks never see it.

`tests/compaction.test.ts` runs ADR 0033's cases and requires ADK's recorded stored events and the agents' requests (the summarizer's are asserted on their own): directly on the loop, and through `runSyndicateTurn`. It continues a session ADK compacted, whose summary anchors the next, and compares the ledger rows of a compacting turn. `tests/compactionProbes.test.ts` plants facts (a value with its unit, a corrected value, a path, a URL, an open question, a tool result's handle) and checks them by exact match: offline in the summarizer's input, and against a real model's summary when `COMPACTION_PROBE_MODEL` names a funded model.

## Self-correction

`lib/runtime/native/selfCorrection.ts` does what ADK's reflect-and-retry plugins did ([ADR 0034](/decisions/0034-self-correction.md), [ADR 0075](/decisions/0075-native-self-correction-ports-adk-plugins.md)). The texts, ids and counts are the same, so the loop stores the events ADK stored. A `SelfCorrection` is built from the syndicate's `retries:` and holds one turn's counters, kept per run id.

**The model side** (`retries.model_errors`, default 2; `0` turns it off), through the step's `correction`:

- `adk_handle_model_error` ("A tool that triggers reflection. …", no parameters) is one of every step's tools, after the agent's. ADK's plugin put it in the request's toolsDict alone, so the model is told of it only where ADK's model class declared the toolsDict ([ADR 0097](/decisions/0097-reflection-tool-declared-where-adk-declares-it.md)). `declaresReflectionTool` decides per adapter: a Gemini adapter is not told of it, since ADK's own Gemini sent only the request's config, unless a caller marked it with `servedThroughShim`; every other adapter is told of it, as the engine's ADK model classes declared it. A workflow node agent follows the same rule, as ADK's node agents ran under the Runner's plugins. Declared or not, the step can run the tool.
- Two kinds of response are replaced by the reflection call ADK's plugin made, with id `adk_handle_model_error_<uuid>` and the arguments `response_type`, `error_type`, `error_details`, `finish_reason` and `retry_count`:
  - a response that calls that tool itself (`RESERVED_TOOL_CALL`);
  - a response whose finish reason is `MALFORMED_FUNCTION_CALL`. A Gemini adapter on the contract reports it as the error's code, which the genai mapping reads back as the finish reason, as ADK's Gemini reported both ([ADR 0088](/decisions/0088-native-parity-followups.md)), so a malformed call is retried.
- On a Gemini adapter the reflection call is signed, where ADK's plugin stored it unsigned ([ADR 0103](/decisions/0103-workflow-retry-spelling-and-signed-reflection-call.md)). `reflectionSigning(adapter, model)` decides: the call carries the replaced response's `thoughtSignature` (its first call's, else its first signed part's), or, on Gemini 3 and later, Gemini's placeholder `skip_thought_signature_validator` when the response had none, as after a `MALFORMED_FUNCTION_CALL` ([ADR 0160](/decisions/0160-gemini-4-reads-earlier-turns-as-text.md)). Gemini 3 and 4 reject a request whose current turn holds an unsigned call, and Gemini 4 takes the placeholder there (confirmed live), so the next request passes where ADK's got Gemini's 400. Every other provider's reflection call is stored unsigned, as ADK stored it. On Gemini 4 the step also retries a response whose error code is `MALFORMED_RESPONSE` (an empty answer Gemini 4 gives now and then on a clean request), with the same reflection call (`ReflectionSigning.alsoRetry`, ADR 0160). This is the one field in which a self-correction event differs from the one ADK stored.
- The loop runs the call like any other, and the tool answers with reflection guidance.
- The count is per agent, and any other response resets it, a streamed partial included.
- Past the limit, the step stores the event ADK stored for a callback that threw: `UNKNOWN_ERROR`, "Error in plugin 'reflect_retry_model_plugin' during 'afterModelCallback' callback: …". The run ends with `error`.

**The tool side** (`retries.tool_errors`, default 3; `0` turns it off), through each call's `CallCorrection`:

- A tool that throws an Error, and a call naming no tool, answer with reflection guidance: `response_type`, `error_type`, `error_details`, `retry_count` and `reflection_guidance`.
- Past the limit, the guidance says the retry limit is exceeded and not to use the tool again.
- A call that answers resets its tool's count.
- The calls run in parallel, but they are counted in call order, as ADK counted them running one after another.

ADK's quirks are kept on purpose, so stored events match the ones ADK stored:

- the reflection tool's guidance always says "attempt 1";
- a partial resets the model count.


## Task mode

`mode: task` ([ADR 0033](/decisions/0033-context-task-code.md), [ADR 0081](/decisions/0081-native-task-mode-ends-a-node-on-finish-task.md)) runs as ADK 2.2 ran it, in `lib/runtime/native/taskMode.ts`:

- **The tool.** The request declares `finish_task` after the agent's own tools and before the reflection tool. Its parameters are the agent's output schema, or ADK's default (`result`, a string summary) when it has none. A schema whose `type` is not Gemini's `OBJECT` is wrapped under `result`, a lowercase `object` included, as ADK compared it to `Type.OBJECT`. Its description and the line it adds to the instruction are ADK's, word for word.
- **The answer.** A call missing a top-level required key answers ADK's error naming the keys; any other call answers `Task completed.` (stored `{ result: "Task completed." }`).
- **The schema.** The output schema is never the response schema in task mode. The `set_model_response` line still joins the instruction when an output schema sits beside tools on a model that cannot take both, as ADK's instruction processor wrote it, though no `set_model_response` tool is declared.
- **How it ends.** A run marked `taskNode` holds the latest `finish_task` call's arguments, and the event that answers it with success gets, before it is stored, `output` (the arguments, unwrapped from `result` when they were wrapped), `nodeInfo.messageAsOutput`, and the output under the agent's `outputKey` in its `stateDelta`. The run then ends `final` with that `output`, never asking the model again, as ADK's `runTaskMode` ended a workflow node. A plain run goes on after the answer, as ADK's `LlmAgent.runAsync` did; the schema allows `mode: task` on workflow nodes only, where the [workflow agent node](/overview/workflow-agent-node.md) sets `taskNode` and stamps the node's path.

`code_execution: gemini` needs nothing of its own in the loop: the request asks Gemini for its code-execution tool (`code_execution` first among Gemini's own), the Gemini adapter returns the code and its result as carried parts on the next part ([ADR 0065](/decisions/0065-gemini-carried-parts-and-server-side-invocations.md)), and the event stores them as ADK's did: the genai mapping writes them out as the `executableCode` and `codeExecutionResult` parts Gemini sent, with their signatures, before the part that carried them ([ADR 0100](/decisions/0100-gemini-row-asserted-on-the-engine-adapter.md)). A history holding raw `executableCode` and `codeExecutionResult` parts (as ADK's own Gemini class stored them) is read as fenced text, as ADK's code-execution processor read it.

## Approvals

A tool listed in an agent's `require_approval` does not run when called ([ADR 0028](/decisions/0028-approval-gates.md)): the loop stores an `adk_request_confirmation` call and the run ends `paused` (step 3 above). The person's answer is the next user message: a function response to that call carrying `{ confirmed }` (`approvalResponsePart`, `lib/runtime/approvals.ts`), or the same as JSON under `response`.

`lib/runtime/native/interrupts.ts` reads it before every step, as ADK's request-confirmation processor did ([ADR 0077](/decisions/0077-native-approvals-port-the-confirmation-processor.md)):

1. **The answers** are the `adk_request_confirmation` responses in the latest user event, events on another branch left out. With none, the step goes on as usual.
2. **The gates** are the `adk_request_confirmation` calls whose ids the answers name:
   - a request authored by the user is refused (`untrusted_request`);
   - a request authored by another agent is skipped;
   - a request whose pinned call has no id or name is refused (`malformed_request`);
   - a request whose pinned call this agent has already answered is skipped, so a later step never runs the call again.
3. **The binding.** Each pinned call must match a call this agent made, by id. Its tool must be one of the agent's tools. Its name and arguments must equal the call's. The tool must require approval, or have asked for it through `requestConfirmation`. A pinned call that fails a check is refused with ADK's `IntentMismatchError` text, "Tool confirmation rejected for function call '<id>': <reason>.", and nothing runs or is stored. The loop throws it out of the turn, as ADK did.
4. **The run.** The bound calls go through the loop's own call path, with the answer in their context (`confirmation`):
   - an approved call runs its tool;
   - a refused call answers "This tool call is rejected.";
   - self-correction and the `tool.execute` span apply as to any call, under the run's agent span.

   Their response is stored as its own event before the step builds its request, so the model reads the result. Only the pinned call runs: a call that ran beside it in the paused step keeps no response.

An approval ADK opened before 1.0.0 resumes on the loop. A plain-text "yes" is not an answer, as it was not on ADK, whose `plainTextToolConfirmation` no surface turned on.

## Consent

With `credentials` (the run's credential store, pinned to its app) each call's `accessToken(provider)` reads the user's grant ([ADR 0072](/decisions/0072-tool-credentials-sealed-per-user.md)). With `consent` as well, a call whose provider the user has not granted asks for it, and the run pauses on an `adk_request_credential` call (step 3 above) ([ADR 0085](/decisions/0085-oauth-consent-pauses-on-adks-credential-request.md), [tool contracts](/tools/tool-contracts.md#the-consent-step)). The request's `auth_config` carries the authorization URL and the state nonce, never the client secret or the PKCE verifier, which stay in the consent step.

Once the server's callback has stored the grant, `runSyndicateTurn` stores the person's next message as the request's answer, `{ credentialKey, granted: true }` (`credentialResponsePart`, `lib/runtime/credentials.ts`). `grantedCalls` in `lib/runtime/native/interrupts.ts` reads it before every step, ahead of the approval resume, as ADK's auth preprocessor ran ahead of request-confirmation:

1. **The answers** are the `adk_request_credential` responses in the latest user event, provided the agent has stored nothing with content since. At the top that is the last event with content; in a workflow walk another node's events may come between the answer and the node's resume ([ADR 0128](/decisions/0128-oauth-consent-inside-workflow-nodes.md)).
2. **The requests** are this agent's `adk_request_credential` calls with those ids. An answer naming none, or not granting the request's `credentialKey`, is ignored, as ADK ignored an answer that did not bind. A request an earlier grant already bound is closed, so a replayed grant runs nothing, as a replayed approval runs nothing; ADK ran the call again ([ADR 0101](/decisions/0101-native-loop-security-gate.md)).
3. **The run.** The calls the requests name (`function_call_id`) run again, from the latest event this agent authored that made them, through the loop's own call path, and their response is stored before the step builds its request. The history keeps the call and its latest answer side by side, as ADK's content processor did, so the model reads the result and not the pending notice. A later step finds the agent's own events last, so the call runs once. A call that asks again pauses the run on its new request.

ADK's preprocessor differed in two places. It re-ran the call from the latest event of any author, so a call forged into a user event under the paused call's id would have run with the forged arguments; the loop reads only the agent's own events ([ADR 0101](/decisions/0101-native-loop-security-gate.md)). And its answer carried the authorization response, which it exchanged in-process with the client secret its request event stored. Here the callback route exchanged the code before the message arrived, so the answer carries no credential. A delegated subagent's loop gets the parent's credentials and its consent step, with every flow bound to the caller's app (`consentPinnedTo` in `delegate.ts`), so the callback stores the grant where the run's pinned credentials read it ([ADR 0118](/decisions/0118-skill-scripts-and-oauth-consent-inside-delegated-subagents.md)). A workflow node's loop, and a nested walk's, get the consent step pinned the same way, and a node's consent pause reaches the turn through the walk ([ADR 0128](/decisions/0128-oauth-consent-inside-workflow-nodes.md), [Workflow scheduler](/overview/workflow-scheduler.md#oauth-consent-in-a-node)).

## Questions

An `ask_user` call ([ADR 0031](/decisions/0031-ask-user.md)) is a long-running call: the tool returns nothing, the model event lists the call in `longRunningToolIds`, and the run ends `paused` with the call's id in `pending` and no response stored. While it is open, `runSyndicateTurn` stores the person's next plain-text message as the call's function response, `{ result: <text> }` (`questionAnswerPart`, `lib/runtime/questions.ts`), and runs the agent that asked: the orchestrator, or in plan-dispatch the route, its interrupted turn replayed raw.

The loop needs no resume of its own for it ([ADR 0079](/decisions/0079-native-questions-resume-through-the-history.md)). The first step's history holds the call and the answer side by side (the answer is moved next to its call, as ADK's content processor moved it), so the model reads the answer as the call's result and the agent continues its tool loop. ADK's request-input processor re-ran only a node tool (a workflow run as a tool) paused on an `adk_request_input` call, and no agent lists one; a workflow's own pause resumes through the [workflow scheduler](/overview/workflow-scheduler.md#ask_user-nodes-the-resume).

Only an agent asks. An `ask_user` call in an event the user authored is no question, so a forged call never takes the next message as its answer, as approvals refuse a user-authored request ([ADR 0088](/decisions/0088-native-parity-followups.md)).

A question ADK opened before 1.0.0 is answered on the loop. `tests/questions.test.ts` and `tests/questionsA2a.test.ts` run every conversation and require ADK's recorded results and stored events; `tests/nativeQuestions.test.ts` runs the conversation directly on `runAgentLoop`, and answers the question session fixture 04 holds, which ADK stored.

## Delegation

A DELEGATE syndicate's orchestrator lists each subagent as `subagentTool(agent)`: named for the agent, described by its description, with one string parameter `request`, as ADK's `AgentTool` declared it. A `yaml_reference` subagent is the nested syndicate's orchestrator under the entry's name and description, listing its own subagent tools; a nested workflow is its whole graph and a nested plan-dispatch syndicate its own turn (below). The compile refuses a `yaml_reference` chain that reaches itself, or that goes past 16 levels, by name and before any model call ([ADR 0101](/decisions/0101-native-loop-security-gate.md)). `runCall` asks `subagentOf(tool)` before the generic path, and `runSubagent` (`lib/runtime/native/delegate.ts`) runs the call as ADK's `AgentTool.runAsync` ran it ([ADR 0074](/decisions/0074-native-delegation-runs-a-child-loop-as-agent-tool-does.md)):

1. **The subagent's own session.** It is filed under the agent path in the caller's store, with the caller's user id and session id, not a branch of the caller's session ([ADR 0111](/decisions/0111-pauses-inside-nested-syndicates.md)): `childAppName` gives `<app>/<caller>/<subagent>` below a top-level agent and `<parent app>/<subagent>` below a delegated one, whose loop runs `delegated`. The first call creates it from the caller's state (the session's, then the call's writes, `temp:` keys dropped). Every later call, in this turn or another, continues it, so the subagent sees its earlier requests and answers. A session an earlier release filed under the subagent's name alone, ADK's key, is continued instead when none exists under the path and the caller called the subagent before in its own session, or a pause waits there (`legacyChild`).
2. **The request as a message.** `{ role: 'user', parts: [{ text: request }] }` is stored as a user event under a fresh `e-<uuid>` invocation id. A turn already stopped answers `''`.
3. **The child loop.** The subagent runs on `runAgentLoop` as its run's root: not streamed, under the turn's controls and signal (its calls count toward `max_steps`), with the caller's memory and adapters. None of its events reach the caller's stream or session.
4. **State out.** Each event the child stores has its state writes, `temp:` keys aside, written into the call's state delta. They land on the caller's response event, an `outputKey` write among them.
5. **The answer.** The result is the last event's non-thought text, joined by newlines, or `''` when it has no parts (a failed model call). With an output schema it is parsed as JSON, and text that does not parse fails the call with the parser's message. Once the turn has stopped, no further child events are read.

A `yaml_reference` to a workflow syndicate is a `workflowSubagentTool` instead, holding the whole graph ([ADR 0098](/decisions/0098-workflow-subagent-and-node-approvals.md)). `runCall` asks `workflowSubagentOf(tool)` next, and `runWorkflowSubagent` runs the call as steps 1, 4 and 5 say, with the graph's walk (`runNativeWorkflow`, which `lib/compileNative.ts` hands over) in place of steps 2 and 3: the walk stores the message and yields the events ADK's Runner yielded for a `Workflow` root, and the answer is the last one's text, never parsed. A node that gave up fails the call ([As a subagent](/overview/workflow-scheduler.md#as-a-subagent)). A walk that ends paused (an `ask_user` node, a gated agent node) resolves the call to a `SubagentPause` with its open interrupts, as a paused child run does, and `resumeWorkflowSubagent` walks the graph again on the answer ([ADR 0111](/decisions/0111-pauses-inside-nested-syndicates.md)).

### Nested dispatch syndicates

A `yaml_reference` to a plan-dispatch syndicate classifies and routes as it does at the top, as a turn of its own on its own conversation, wherever it runs: a delegated call, a dispatch route, a workflow node ([ADR 0120](/decisions/0120-nested-dispatch-syndicates-route-as-at-the-top.md)). `compileEntrySpec` returns a `DispatchSpec` (the entry's name and description, the loaded file, the compile options its routes load with); its routes compile when its turn routes to one. When it compiles, the references below it are loaded, not compiled, so a cycle or a chain past 16 levels is refused by name before any model call, and a route named as the entry is refused.

- **One turn runner.** `runSyndicateTurn` sets `TurnControl.nestedDispatch` (`lib/runtime/turnControl.ts`) to `runNestedDispatch`, which runs the turn runner's inner function with the nested config on the child session its caller opened: the turn's store, memory, credentials and log, the same `TurnControl` (one `max_steps`, one signal, one deadline), never streamed, no guards (the turn at the top lists a nested syndicate's guards), grants read and stored under the root's app with the consent step pinned there (`consentPinnedTo`). The code below the runner reaches it through the hook: `nestedDispatchWalk` (`lib/runtime/native/delegate.ts`) wraps it as a walk, and `dispatchSubagentOf` (`lib/compileNative.ts`) makes that a `workflowSubagentTool` for a delegated call and a `NestedRun` for a workflow node.
- **The answer.** The caller reads the nested turn's final text, the route's answer, and records its state writes on the call's response (or the route's or node's event). The classifier runs in its throwaway lane, so its JSON never enters a conversation.
- **Delegated**, its conversation is the delegation key `<app>/<caller>/<entry>`. A pause leaves the call open (`SubagentPause`), and `resumeWorkflowSubagent` runs the nested turn again with the answer: a decision as it came, a question's answer as the person's text, any message once a grant is stored.
- **As a route or a node**, its conversation is `<app>/route:<route>` or `<walk's app>/node:<node>`; how each pauses is under [A pause inside a subagent](#a-pause-inside-a-subagent) and in the [Workflow scheduler](/overview/workflow-scheduler.md#as-a-route-or-a-node).

### Concurrent delegations

Calls to subagents in one step run at once ([ADR 0116](/decisions/0116-a-steps-subagent-calls-run-at-once-under-max-concurrency.md)). `runCalls` makes one `DelegationGate` per step, sized by the agent's `maxConcurrency`: the syndicate's root `max_concurrency`, on its orchestrator, default `DEFAULT_MAX_CONCURRENCY` (4). A nested syndicate's orchestrator runs its own delegations under its own file's key. Each delegated call (a subagent, a nested workflow) enters the gate synchronously, in call order, before any call runs, and waits for its ticket in `runCall`:

- **The cap.** At most `max_concurrency` children run at once; the rest start in call order as slots free up. A slot is held from the child's start to the end of its run, so self-correction's in-order bookkeeping after it holds none. `max_concurrency: 1` runs them one after another, as ADK did.
- **One session, one lane.** Two calls to the same subagent in one step continue one child session, so they run one after the other in call order, while other subagents run beside them.
- **Stored order.** The step's response event is built once every call has answered, its parts in call order, and the open calls a paused child left are listed in call order: the stored history does not depend on which child finished first.
- **Pauses.** A child that pauses leaves its call open while the others finish; their responses are stored and the run ends paused on the open call, as above.
- **Cancel.** The children share the turn's signal: a cancel or the deadline aborts every running child, a call still waiting for a slot answers `''` without running, and the step stores no response.
- **Budget.** Every child's model call counts toward `max_steps` as it starts; the children entered first in call order reach the model first.
- **Durable runs.** A checkpoint is taken only at a step boundary, where every call in every session of the run has its response ([ADR 0113](/decisions/0113-durable-runs-checkpoint-the-sessions-beside-the-job.md)), so a child that finishes while another still runs is no boundary.

### Live events from a delegated run

A surface that passes `events.onAgentEvent` sees each delegated run as it happens ([ADR 0135](/decisions/0135-delegated-runs-report-live-through-on-agent-event.md)). `runSyndicateTurn` sets `TurnControl.agentEvents`; `runChild` reads it, runs the child with `stream: true` so its thinking and text arrive as partials, and hands every event the child's loop yields to it, with an `AgentBranch`: the agent, its `path` (the caller at the top of the delegation down to it, from the loop context's `agentPath`, which the child's own delegations extend) and the `callId` of the call that started it. Partials are skipped when the call records state and reads its answer, so the sessions hold what they hold without the observer. `walkChild` hands on a nested workflow's events under the workflow's name; a delegation inside that walk starts its path again at the node's agent. Without the callback a delegated run does not stream, as before. An observer that throws is ignored.

Other calls in a step start at once, uncapped, as they always have ([ADR 0071](/decisions/0071-native-loop-runs-calls-as-adk-stores-them.md)). The DELEGATE relay fallback stays in `runSyndicateTurn`, which reads the drained run.

### A pause inside a subagent

A child run that ends paused (an `ask_user` call, an approval request, a skill script run's approval, an OAuth consent request, or a pause inside its own delegated call) leaves the call open ([ADR 0110](/decisions/0110-pauses-inside-delegated-subagents-reach-the-turn.md), [ADR 0118](/decisions/0118-skill-scripts-and-oauth-consent-inside-delegated-subagents.md)):

1. **The call stays open.** `runSubagent` resolves to a `SubagentPause`. `runCall` stores no response for the call and records its id; the step's other responses are stored, and the run ends `paused` with the open call among its pending ids. The request stays where the child stored it, in the child's own session, in the shape it always had.
2. **The turn finds it below.** `delegatedPauses` (`lib/runtime/native/interrupts.ts`) walks from a session's open calls (no later response, no user text since, made by an agent) into the child session each call ran in (under the agent path, else the old key): the child's own open approval request, question or consent request is the pause, or the walk follows the child's own open calls, at most 16 levels. In a nested dispatch syndicate's conversation, `conversationPause` finds what it waits on as the turn finds it at the top: a route's pause record (`routePause`, followed down), a route's open approval request, question or consent request, else a pause inside a call a route left open, filed `<conversation>/<route>/<sub>`; `pauseBelow` falls to it when a subagent's own checks find nothing ([ADR 0120](/decisions/0120-nested-dispatch-syndicates-route-as-at-the-top.md)). In a nested workflow's child session, the workflow's own pause record names the open interrupts, and the agent node's approval request or the `ask_user` node's question among them is the pause, the node last on the path; a node that is itself a nested workflow raised its walk's requests again there, and the walk follows it down by id to the node that asked ([ADR 0119](/decisions/0119-workflow-routes-and-nodes-pause-the-turn.md)). `runSyndicateTurn` ends the turn `input-required` with the request, question or consent request (`result.approval`, `result.input`, `result.consent`), its `path` naming the agents from the turn's own down to the one that asked.
3. **The answer travels down.** The answer is the conversation's next user event, as for a pause at the top. Before each step, after the approval resume, the loop asks `resumedDelegations` which open subagent calls that message answers, by interrupt id, and runs each with `resumeSubagent`: the answering parts become the child's next user message, under a fresh invocation id, and the child's loop runs on, binding an approval to its pinned call (`approvedCalls`), binding a grant's answer to its own consent request and running the paused call again (`grantedCalls`), or reading a question's answer from its history, as at the top. A grant's answer is stored only once the callback has stored the grant; until then the turn repeats the request and runs nothing. A nested workflow's call resumes with `resumeWorkflowSubagent`: the walk's own resume reads the decision, or the answer as ADK's explicit reply to its `adk_request_input` call. The child's answer is stored as the open call's response.
4. **One at a time.** A child that pauses again leaves the call open again. When other open calls still wait, the run ends paused on them without a model step; the caller steps once every open call has a response.

The answer event in the caller's session answers no call of the caller's, so its history leaves it out once the open call's response follows.

A nested workflow or a nested dispatch syndicate run as a dispatch route or a workflow node pauses the turn too, without an open call: through the route's pause record in the conversation, or the node's own pause on its caller's walk ([ADR 0119](/decisions/0119-workflow-routes-and-nodes-pause-the-turn.md), [ADR 0120](/decisions/0120-nested-dispatch-syndicates-route-as-at-the-top.md), [Workflow scheduler](/overview/workflow-scheduler.md#as-a-route-or-a-node)). A nested dispatch syndicate as a route (`runDispatchRoute`, `lib/runtime/syndicateTurn.ts`) runs on `<app>/route:<route>`; the conversation stores the message and either the route's answer or, when its turn pauses, the route's pause record naming the one interrupt. The turn reports the request with the path from the route down (`['Team', 'Ops']`), and the next message resumes the route without classifying: a decision (`decidedBy: approval`), a plain-text answer (`answer`), or, once the grant is stored, any message (`consent`). A message before the grant repeats the consent request, and a non-decision while an approval waits repeats it; neither stores anything.

Not done by the loop: transfer (`transfer_to_agent`), and an approval or a question inside a workflow node's own delegation (an OAuth consent there reaches the turn, [ADR 0128](/decisions/0128-oauth-consent-inside-workflow-nodes.md)). A remote (`a2a_agent_url`) route inside a nested dispatch syndicate derives its remote conversation id from the session id and the route's name, which it shares with a same-named remote route at the top.

A `temp:` key a tool writes is visible to the rest of the run, as ADK's live session state made it: the next step's instruction placeholders, its toolsets, and the next step's calls read it. The loop reads each event's `temp:` keys just before the store drops them, and lays them over the session's state when it builds a request or a call's context (`lib/runtime/native/tempState.ts`). They are never written into the session object, since a store that saves the whole session would keep them.

## The runtime flag

`lib/runtime/runtimeFlag.ts` names the runtime: `native`, the only one (`DEFAULT_RUNTIME`). The turn's `runtime` option and `MELCHIZEDEK_RUNTIME` stay readable, so a deployment that names its runtime keeps working: `native` is accepted and changes nothing, `adk` throws `RuntimeRemovedError`, which names 1.0.0 and the fix, and any other value is a configuration error ([ADR 0107](/decisions/0107-release-1-0-0-removes-adk.md)). The A2A server (`createA2AApp`), the chat and the worker read the setting at startup, so a server configured for ADK fails to start rather than serve on a runtime it did not ask for. `describeRuntime` returns the runtime and where it came from, which `melchizedek-doctor` prints, reporting a leftover `adk` as a problem. The wiki agent runner (`lib/wiki/agentRun.ts`) reads the same flag.

`@google/adk` is not a dependency of the package, and nothing in it loads ADK (`tests/importGraph.test.ts`); `@google/genai` is used only by the Gemini adapter, the image tools and memory embeddings.

`runSyndicateTurn` keeps its own logic (routing, guards, the relay fallback, approvals and questions read from the stored events) around what runs one agent. `runNativeAgent` (`lib/runtime/nativeTurn.ts`) does what ADK's `Runner` did before the agent ran:

1. It reads the session, which must exist.
2. It stores the message as the user's event under a new `e-` invocation id.
3. It runs `runAgentLoop`, with the turn's one `SelfCorrection`, built from the syndicate's `retries:`.

The turn runner wraps the stream in `traceAgentRun`, so the turn's root span sits over the loop's [spans](#the-spans).

The turn runner drains the events through `drainAgentStream`, so the result has one shape: text, grounding, usage, a pending approval or question, errors. The adapter for each model id is what `CompileOptions.resolveModel` returns when that is a `ModelAdapter`, so a caller's BYOK key pays for the call; an id it returns, or the YAML's id when there is no resolver, gets `resolveAdapter` for the id (`nativeAdapterFor`). An ADK model class is refused (below). `nativeAdapterFor` resolves each agent's `fallback_model` and compaction `summary_model` when it is built. The request goes out under the resolved adapter's own id, else the id the resolver returned, else the YAML's (`wireModelOf` in `lib/compileNative.ts`). A resolver that answers `scripted/boss` with an adapter under `claude-sonnet-4-6` therefore has the adapter, the span and the circuit breaker see `claude-sonnet-4-6`; `nativeAdapterFor` maps that id, for the agent and each delegated subagent, back to what the resolver returned. A per-request Vertex AI endpoint does not reach a call yet. Memory search goes to the engine's `MemoryService`. A single agent, a DELEGATE syndicate (each subagent a `subagentTool` holding its own compiled agent, a remote one the A2A tool), a plan-dispatch syndicate (the classifier and a local route) and a `workflow:` syndicate (the engine's scheduler, through `runNativeWorkflow`; [the native turn](/overview/workflow-scheduler.md#the-native-turn)) all run on the loop. `tests/nativeTurn.test.ts` runs conversations and requires ADK's recorded results and stored events.

Every suite runs once, on the loop, in every `npm test`. `tests/packageSurface.test.ts` runs every shipped syndicate from source and from the build, and CI's consumer step installs the packed tarball alone, runs a turn, serves an A2A message and checks that `adk` is refused.

### ADK's recorded side

The parity suites compare the loop against ADK's side as recorded in `tests/fixtures/adk-reference/<suite>/<case>.json` against ADK 2.2 ([ADR 0108](/decisions/0108-adk-reference-recorded-by-the-parity-suites.md)). `tests/helpers/adkReference.ts` reads each case's ADK side from its file by name. The recordings are data: nothing re-records them, since there is no ADK to run, and a suite whose engine side changes on purpose updates its fixture in the same change and says why. They are in one canonical JSON form: UUIDs renumbered in order of first appearance, each stored event's id as `ev000001`, …, and event times one second apart from 2026-01-01 in the events' order, and a suite passes its own side through the same form before comparing. A recording holds what the test compares (requests without their signal, call counts, stored events, routes, progress lines, outputs, ledger rows, error messages).

What the loop does not run fails before any model call, with an `UnsupportedOnRuntimeError` that names the feature:

| Refused | where | until |
|---|---|---|
| an `ask_user` tool on a workflow node's agent (the schema refuses it first; this catches a config that skipped validation) | `refuseOnNative` | a ticket that lets an agent node pause |
| a tool node whose tool is unregistered or long-running, with ADK's compile-time message | `refuseUnrunnableNodes` (lib/workflow/turn.ts) | none planned |
| a caller's `transformAgent` (it transformed ADK agents) | `refuseOnNative` | none planned |
| an ADK model class from `resolveModel` (an agent's model, a subagent's, `fallback_model`, `summary_model`); the message says to return a model id or a `ModelAdapter` from `melchizedek-agents/model` ([ADR 0088](/decisions/0088-native-parity-followups.md)) | `compileNative`, `nativeAdapterFor` | none planned |

A turn ADK paused before 1.0.0 (an approval request, an `ask_user` call) stored ADK's own events, and resumes on the loop: an approval as [Approvals](#approvals) describes, a question as [Questions](#questions) describes.

## The spans

A run writes the ledger rows an ADK run wrote ([ADR 0076](/decisions/0076-native-loop-spans-feed-the-same-ledger.md)). The ledger reads a turn's spans, and it depends on three that ADK opened, so the loop opens the same three under its own names, in scope `melchizedek.runtime` (`lib/runtime/native/telemetry.ts`):

| the loop's span | ADK's | covers | the ledger reads |
|---|---|---|---|
| `agent.invoke <name>` | `invoke_agent <name>` | the agent's run, opened when the run starts | the agent of every `llm.request` below it (`adk_telemetry.agent`); its own row |
| `model.call` | `call_llm` | one step, with its `llm.request` (two when a fallback answers) | the step's payload row in `adk_payloads`; its own row, without tokens or payload |
| `tool.execute <name>` | `execute_tool <name>` | one tool call, under the agent span | its duration, in `adk_turns.tool_ms`; its own row, with its arguments and result |

`agentLoop.ts` opens them through three hooks: `traceAgentInvocation` around the run, `traceModelCall` around each step and `traceToolCall` around each call. A workflow turn adds `workflow.invoke` and `node.execute` around them, and `tool.execute` around a tool node's call ([the workflow's spans](/overview/workflow-scheduler.md#the-spans)). The tracer's lineage and the exporter read both naming schemes, the loop's and ADK's, through `lib/observability/lineage.ts`. As ADK's did, the loop's spans reach the in-process listeners and the ledger, and are printed only with `OTEL_CONSOLE_ALL_SPANS=true`.

What they carry:

- **The `gen_ai.*` attributes ADK's spans carried**: operation, agent name and description, conversation id, tool name and call id, usage and finish reason. `gen_ai.request.model` is the agent's model, as on ADK's `call_llm`; `gen_ai.system` is the provider of the adapter that answered.
- **A step's payload.** A `model.call` whose call did not fail carries `llm.payload.request` (the `ModelRequest`, its signal left out) and `llm.payload.response` (the adapter's final response). A failed step carries none: its `llm.request` carries the failed call's payload, as on ADK, where a failed `call_llm` never ended. With `TELEMETRY_PAYLOADS=off` nothing is recorded.
- **A tool call's arguments and the start of its result.** `tool.args` and `tool.result` hold each as JSON, run through the telemetry redactor and then cut at 8,192 characters (`TOOL_ATTRIBUTE_MAX_CHARS`), with `tool.args_truncated` / `tool.result_truncated` when cut, so the ledger's span tree shows a call without the payload tier ([ADR 0139](/decisions/0139-the-ledger-keeps-the-span-tree.md)). A tool node's call carries the same. The root span's `ToolCall` and `ToolResponse` events still hold the whole of both. A tool span records `tool.error` for an error response and `tool.pending` for a long-running call that answered nothing.
- **How a step stopped and what the cache did.** `llm.finish_reason` (the contract's: `stop`, `tool_call`, `max_tokens`, `content_filter`, `error`, `other`) on `model.call` and on each `llm.request`, `llm.error_code` on both for a failed call, and on `llm.request` `llm.tokens.cache_read` and `llm.tokens.cache_write`, the parts of `llm.tokens.input` the provider read from or wrote to its prompt cache, set only when it reported them. The step hands `traceLlmGeneration` the contract response each `LlmResponse` was mapped from (`source`), since an `LlmResponse` has no field for a cache write.
- **How the run ended** on the agent span: `agent.end_reason`, `agent.steps`, and `agent.stop_code` for a stopped run.
- **The agent's `metadata:`** on the agent span, each key as `meta.agent.<key>`, its string values through the telemetry redactor ([ADR 0141](/decisions/0141-metadata-and-the-task-state-hook.md)).

Every one of these spans, the root, `llm.request`, a script's and a workflow's spans gets an `adk_telemetry` row with `parent_span_id`, `kind` and `error`, so the ledger stores the turn's tree ([ADR 0139](/decisions/0139-the-ledger-keeps-the-span-tree.md)): `ledgerSpanKind` (`lib/observability/lineage.ts`) names which spans and their kind (`turn`, `agent`, `model`, `tool`, `script`, `node`, and `step` for a step of a program's run, [Runs and steps](/overview/runs.md)). A row's parent is the nearest ancestor that has a row: the tracer's span lineage records it on the span as `ledger.parent_span_id` when the span starts, while every ancestor is still open, and only where it differs from the direct parent (a `credential.refresh` between a tool call and what it calls). The parity suites compare ADK's rows (the root and each `llm.request`) and set the tree's columns and attributes aside; the tree's own values are checked beside them.

The rows differ from the ones ADK wrote in two places. A step's own payload row holds the engine's request and response shapes, and its `provider` column names the provider where ADK's said `gcp.vertex.agent`. And a step's calls run side by side, so `tool_ms` sums their durations where ADK's sum was wall time. The root span is the turn runner's: `runSyndicateTurn` wraps the stream in `traceAgentRun` with the metadata ADK's run had ([the runtime flag](#the-runtime-flag)). It is always the root of a new trace, whatever span the calling code has active, and inside a run it carries the run's key ([ADR 0159](/decisions/0159-a-run-is-a-trace-of-steps-a-turn-joins-it-by-key.md)). It adds the syndicate's `metadata:` as `meta.<key>` attributes on every root span of the turn, so on the turn's `adk_turns.attributes`; an attribute the caller passes in `trace.attributes` wins a key both name (an A2A request's own metadata never does, [A2A](/protocols/a2a.md)). The limits, the drop of a credential-shaped value and the redaction are one set (`lib/observability/metadata.ts`, [ADR 0141](/decisions/0141-metadata-and-the-task-state-hook.md)).

### A turn without spans

`runSyndicateTurn({ trace: false })` records nothing. The turn's control (`lib/runtime/turnControl.ts`) carries `untraced`, and every span the engine opens inside the turn reads it through `turnUntraced()` first: the root span (`traceAgentRun`), the loop's `agent.invoke`, `model.call` and `tool.execute`, a workflow's `workflow.invoke` and `node.execute`, every `llm.request` (`traceLlmGeneration`, the compaction summary's included), a memory search's embedding span and `credential.refresh`. Each gets a non-recording span instead (`startEngineSpan` in `lib/observability/tracer.ts`), and none of them starts the tracer. So no row reaches `adk_telemetry`, `adk_turns` or `adk_payloads`, nothing reaches the console exporter, the in-process listeners (`onSpanEnd`) or an OTLP endpoint, whether or not another turn in the process started the tracer. The turn runs under OpenTelemetry's `suppressTracing` context as well, so a library span opened through the OpenTelemetry API records nothing while a tracer is registered. The step budget and the token charge are unaffected: `traceLlmGeneration` still charges every call, and the result's `usage` counts it. The default is traced; the A2A server and the chat bin always pass trace metadata, and the consumer smoke test (`scripts/ci/consumer_turn.mjs`) and `scripts/gemini_engine_check.ts` pass `false`. Work a surface runs after the turn, such as memory ingestion, is not the turn's and traces as usual. `tests/traceOff.test.ts` runs turns against a loopback ledger and OTLP collector.
