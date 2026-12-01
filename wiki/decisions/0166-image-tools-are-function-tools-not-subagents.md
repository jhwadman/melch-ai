---
type: decision
title: "ADR 0166: Image tools are function tools, not AgentTool subagents"
description: "generateImageTool and inspectImageTool are own function tools that handle image bytes directly, because an AgentTool returns only text."
tags:
  - decision
  - tools
  - images
status: stable
generated:
  by: claude-code/claude-haiku-5-5
  at: 2026-11-24
sources:
  - resource: lib/tools/generateImageTool.ts
  - resource: lib/tools/inspectImageTool.ts
---

# ADR 0166: Image tools are function tools, not AgentTool subagents

**Decided (in the tree since the 2026-10-01 import):** image generation and blind inspection are own function tools. Each calls the image or vision model itself and works on the file it writes or reads.

**Instead of:** an AgentTool subagent. An AgentTool converts all subagent output to a text function-response, so the inline image bytes from an image model are lost in transit, and image bytes cannot ride into a subagent's context. `inspectImageTool` takes only a file path, so the orchestrator cannot leak a spec into the inventory; judgment stays in a downstream subagent that never sees the image.

How it works: [Tool contracts](/tools/tool-contracts.md)
