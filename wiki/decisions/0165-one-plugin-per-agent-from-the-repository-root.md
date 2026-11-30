---
type: decision
title: "ADR 0165: The repository root is the plugin each coding agent installs"
description: "Claude Code and Antigravity install the skills and the melchizedek MCP server from manifests at the repository root; the maintainer skills are marked internal for the skills CLI; the Scribe briefs leave the tarball."
tags:
  - decision
  - skills
  - packaging
status: stable
generated:
  by: claude-code/claude-opus-5-5
  at: 2026-11-30
sources:
  - resource: .claude-plugin/plugin.json
  - resource: .claude-plugin/marketplace.json
  - resource: plugin.json
  - resource: mcp_config.json
  - resource: tests/pluginManifest.test.ts
---

# ADR 0165: The repository root is the plugin each coding agent installs

**Decided (2026-11-30):** the repository root is one plugin, `melchizedek`, for every agent that has a plugin format: Claude Code through `.claude-plugin/`, Antigravity through a root `plugin.json` and `mcp_config.json`, all naming the same `skills/` and the same `melchizedek` MCP server run from the published package. The contributor skills in `.claude/skills/` carry the skills CLI's `internal` marker, and the Scribe briefs move out of the package to `skill-briefs/`.

**Instead of:** a separate plugin directory or repository; a root `.mcp.json` (it would also configure this repository's own Claude Code sessions); moving the contributor skills out of the repository now; keeping the briefs in the tarball

**Open:** whether the root `plugin.json` also serves Codex's Agent Plugins format, which reads the same file name; a plugin icon; where the contributor skills live after 1.19.0

How it works: [The agent-skills suite](/operations/agent-skills.md#installing)
