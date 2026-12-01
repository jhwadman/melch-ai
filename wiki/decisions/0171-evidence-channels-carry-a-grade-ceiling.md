---
type: decision
title: "ADR 0171: Each clinical-evidence channel carries a grade ceiling set in code"
description: "The evidence grade a record can support is fixed by its channel or its source code, never by a model; a registry record is capped at registered and a preprint never reaches the peer-reviewed grade."
tags:
  - decision
  - tools
  - science
status: stable
generated:
  by: claude-code/claude-haiku-5-5
  at: 2026-11-24
sources:
  - resource: lib/tools/science/types.ts
  - resource: lib/tools/science/trials.ts
---

# ADR 0171: Each clinical-evidence channel carries a grade ceiling set in code

**Decided (ported with the science desk, 2026-09-08):** the highest grade a record supports is decided in code by its channel, and by its Europe PMC source code where one applies. A trial-registry record is capped at `registered`, because it is evidence that a study was begun and never evidence of a result. A preprint is capped at `preprint` however it was asked for, so resolving a preprint's DOI cannot license the peer-reviewed grade.

**Instead of:** the channel asserting its own ceiling for every record it returns. The lookup by source code is what stops a preprint resolved through a peer-reviewed channel from inheriting that channel's grade.

How it works: [Clinical-evidence tools](/tools/evidence-tools.md)
