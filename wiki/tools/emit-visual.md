---
type: tool
title: Emit visual
description: "`emit_visual({ spec, caption? })`: an agent attaches a chart to its answer as a spec the client draws; the A2A server publishes it as an A2UI v1.0 artifact, only under MELCHIZEDEK_A2UI_VISUALS=on and only to a client that declared a renderer."
tags:
  - tools
  - a2a
status: stable
generated:
  by: claude-code/claude-fable-5-2
  at: 2026-12-04
sources:
  - resource: lib/tools/emitVisualTool.ts
  - resource: lib/a2ui/messages.ts
  - resource: lib/runtime/syndicateTurn.ts
  - resource: lib/a2a/executor.ts
  - resource: tests/a2uiVisual.test.ts
---

# Emit visual

`emit_visual` is a registry tool: an agent lists it in `tools:` and calls it with a chart spec and an optional caption. The engine draws nothing. The spec rides the reply as structure, and the client that asked draws it with its own renderer, so no pixels and no URL leave the server ([ADR 0172](/decisions/0172-visuals-as-a2ui-artifacts.md)).

## The call

`spec` is one JSON object whose `type` is `line`, `bars` or `price`; a spec written as JSON text is read as the object. `caption` is one short line, cut to 200 characters; a caption that is not a string is dropped. The tool checks three things and nothing else: that `spec` is an object, that its type is one of the three, and that it serializes to at most 200,000 characters. It answers `{ attached: true }`, or `{ attached: false, reason }` with the reason `spec must be a JSON object`, `spec.type must be price, line or bars` or `spec is too large`.

The result is always an object, and the schema accepts any value for both arguments, so every refusal is the tool's own. A plain-string tool result can be relayed as the answer when the model writes nothing after it; an object never is.

What a spec's fields mean belongs to the client's renderer, which validates in full and drops what it refuses. The tool's description gives the model the three shapes and tells it to plot only numbers a tool returned that turn, and that its prose must be complete without the chart, since the tool cannot tell whether the surface will draw it.

## What a turn keeps

The turn runner collects each call the tool accepted, with the agent that made it, the way it collects `run_code` runs ([Run code](/tools/run-code.md)): from the event stream, by call id. The turn result carries the answering run's as `visuals` (`{ type: 'visual', agent, spec, caption? }`, in order), the first two; no YAML flag gates them. That covers an agent the turn runs directly, a workflow's nodes, and the `agent()` runs of a script syndicate. A nested dispatch route, a script's own nested syndicate and a DELEGATE child do not carry their visuals to the result. A script that discards an agent's answer still carries that agent's visual. Output guards read and rewrite the answer text only: a visual's title, labels and caption are model text that no guard checks.

## Publishing

The A2A server publishes a completed turn's visuals as one artifact, `a2ui`, before the final status, when both hold:

- the operator set `MELCHIZEDEK_A2UI_VISUALS` to `on`, `true` or `1`; and
- the request's message metadata declares a renderer for the engine's catalog: `a2uiRendererCapabilities["1.0"].supportedCatalogIds` contains `https://melch.ai/catalogs/visuals/v1`.

Otherwise nothing is published and the text answer is the whole reply. The declaration is read per message, and the `A2A-Extensions` header is not consulted. While the switch is on, each agent card lists the extension `https://a2ui.org/a2a-extension/a2ui/v1.0` with `params.supportedCatalogIds`.

The artifact holds one data part per visual. A part's value is an array of two A2UI v1.0 messages: `createSurface` (`surfaceId` `visual-1` or `visual-2`, the catalog id) and `updateComponents`, whose components are a root `Column`, a `Text` holding the caption when there is one, and a `Chart` whose `spec` is the agent's. The catalog is the engine's own, since A2UI's basic catalog has no chart: `Chart` beside the basic `Text` and `Column`. It is display-only: no actions, no data model, no image component.

The media type `application/a2ui+json` is on each part and on the artifact's own metadata (`{ mimeType, a2uiVersion: '1.0' }`). The 0.3 REST and JSON-RPC routes keep an artifact's metadata and drop a part's, and serve an array-valued data part as `{"data": {"data": {"value": [...]}}}`, so a client on those routes finds the artifact by `artifactId` and reads the messages there. `tests/fixtures/a2ui_task_v1.json` is the task as the 0.3 REST route serves it, and the wire test holds the server to it.

## Exposure

The spec and caption are model-written and untrusted. The engine passes them through as data: it never interpolates them, fetches nothing on their account and renders nothing. A client must treat a spec as input to validate, and must not fetch a URL a spec names.
