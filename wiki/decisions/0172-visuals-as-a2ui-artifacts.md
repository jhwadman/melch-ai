---
type: decision
title: "ADR 0172: An agent's chart leaves the server as an A2UI artifact the client draws"
description: "A chart is a spec attached by a tool call and published as A2UI v1.0 messages on an artifact, to clients that declare a renderer; the engine never draws, and the chart component is the engine's own catalog."
tags:
  - decision
  - tools
  - a2a
status: stable
generated:
  by: claude-code/claude-fable-5-2
  at: 2026-12-04
sources:
  - resource: lib/tools/emitVisualTool.ts
  - resource: lib/a2ui/messages.ts
---

# ADR 0172: An agent's chart leaves the server as an A2UI artifact the client draws

**Decided (2026-12-04):** an agent attaches a chart by calling `emit_visual` with a spec, and the A2A server publishes it as A2UI v1.0 messages on an artifact, only to a client whose message declares a renderer for the engine's catalog. A2UI supplies the envelope and the handshake; the `Chart` component is a catalog of the engine's own, and each client draws it with its own renderer.

**Instead of:** a chart written into the answer as a fenced block (one client's convention, lifted back out of prose); an image drawn on the server (storage and a URL, and one look for every surface); Vega-Lite or A2UI's unpublished chart catalog as the spec (a second plotting stack per client, and verbose specs that invite a model to write data it did not fetch); the `@a2ui/agent` SDK (a parser-generator dependency for two message shapes); telling the tool whether the surface can draw (no seam carries request metadata to a tool, and the answer must stand without the chart either way).

**Open:** visuals from a nested dispatch route, a script's own nested syndicate or a DELEGATE child are not carried; a script that discards an agent's answer still carries its visual; a guard that rewrites the answer does not see or remove a visual, whose title, labels and caption are model text; nothing checks a spec's numbers against the turn's tool results; interactive A2UI (actions, data model) is not served.

How it works: [Emit visual](/tools/emit-visual.md)
