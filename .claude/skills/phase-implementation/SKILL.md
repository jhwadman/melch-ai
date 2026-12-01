---
name: phase-implementation
description: Running multi-session or multi-phase work on melch-ai — drafting the plan in plans/ in the repo's shape, stopping at the owner's three gates (plan, merge, release), splitting a phase into sessions with disjoint file ownership, the session brief, and the lead verifying each piece against acceptance checks instead of the session's report. Use when a request spans more than one session or subsystem, implements a plan in plans/, carries an open item from an ADR, or says "plan this", "implement phase", "roadmap", "epic", "split this up", "use subagents", "parallel sessions", "cut a release". Not for a single-file change or a one-session fix (do it directly, then commit-review), and not for recording one decision (use sync-wiki's ADR shape).
metadata:
  internal: true
---

# Phase implementation — plan, gate, split, verify

This skill owns no source files. It governs how a large change moves from a
plan in `plans/` to a released version. Decisions live as ADRs in
`wiki/decisions/` (shape in `sync-wiki`); how things work lives in the
subsystem docs.

## The owner's three gates

| Gate | The lead stops and presents | The owner decides |
|---|---|---|
| **Plan** | the plan file in `plans/` with its open questions, each carrying a recommendation | scope, answers, go |
| **Merge** | every phase verified, the gates' output, what was not verified | merge or change |
| **Release** | the version, the `CHANGELOG.md` entry, what a consumer must change | ship |

Nothing is built before the plan gate, merged before the merge gate, or
tagged before the release gate. Pushing to `main`, a tag, `npm stage approve`
(ADR 0127: CI stages the release, a maintainer approves it with 2FA) and any
hand `npm publish` are the owner's acts. Ask for each one; approval at one gate
does not carry to the next.

## 1. Read before planning

`wiki-first` first: `wiki/index.md`, the graph, the docs for every subsystem
the work touches, and `wiki/decisions/` for what is settled or still `Open:`.
Then the code. Mark each claim in the plan **(verified)** — read in code this
pass — or **(verify)** — inferred, naming where to look.

## 2. Draft the plan

One file, `plans/<topic>.md`, titled with the topic and opening with
`Plan, <date>. Owner: <repo>; <who follows>.` Sections in order:

1. **The problem** — what is wrong or missing, with a table
   `Part | Where | Problem` of what exists today (file paths, verified).
2. **The design** — the one idea, as ordered layers or moves; what was
   considered and not used, and why.
3. **Phase 0 … Phase N** — each `## Phase n: <name> (<size>)`, with the exact
   repo-relative paths it creates, modifies or deletes, its tests, and what it
   ends with that can be run (`npx tsc --noEmit` and `npm test` clean). It
   passes the **zero-decision test**: a fresh session could build it without
   choosing a schema, path, key name, dependency or edge-case behaviour. Each
   such choice is decided in the plan or listed under open questions.
4. **Cross-cutting** — **Docs** (each wiki doc that moves, via `sync-wiki`),
   **Package surface** (additive = minor, breaking = major; `package-surface`),
   **Security** (what `security-final-check` will ask), **Migrations** (when
   `db/migrations/` changes: staged, see below), **Order and
   dependencies** (which phases can run in parallel and where they meet),
   **Estimate**, **Out of scope**.
5. **Open questions** — each with a *Recommendation:*, worded so that "yes"
   accepts it, and ordered by dependency (see §4).
6. **Baseline** — numbers measured before Phase 1, filled by Phase 0 when the
   work claims an effect.

Sizes are focused working days, not calendar promises. A real choice the plan
makes becomes an ADR when it is built, not before.

**Migrations are staged.** A schema change is a new numbered file in
`db/migrations/` (applied by `npm run db -- apply`), and the plan splits it:
add the column nullable and ship; write both, backfill in batches, switch
reads; drop the old column in a separate, later release. The plan names how to
go back before merge and the gate that proves it: the `postgres` job in
`.github/workflows/ci.yml` applies twice, and `tests/embeddedPostgres.test.ts`
does the same offline.

## 3. Cold-read the plan

Before the owner sees it, a fresh subagent with no conversation history gets
the plan file and the files it links, and nothing else: no opinion of the plan,
no expected findings. No fresh subagent available: say so at the gate; a
re-read in the authoring session is not this step.

1. It writes back what the plan proposes and how the system works today,
   in its own words. A wrong paraphrase is a finding; a section it cannot
   paraphrase is a blocker.
2. It checks every file, function, command, table or endpoint the plan cites
   as existing. A statement the code contradicts is a blocker. Files the plan
   proposes to create are not findings.
3. It applies the zero-decision test to every phase.
4. Findings return as blocker, major or nit, each naming its plan section.

Answer each finding with fix, contest, escalate or decline. A contest cites
something the reader could open (a file and symbol, an ADR); "it was
intentional" is not evidence, and a comprehension gap is never contested, the
plan lacks context. Evidence only the owner holds is escalated, listed first at
the gate. Never lower a severity; contest it and say why.

One round is the default; a second fresh reader only if the first raised a
blocker that was then fixed; stop after three and list what is open. A reader
that failed or timed out is recorded "not run", never "no findings". The plan
gate says which of these happened.

## 4. Stop for the owner's review

Present the plan and wait. Carry on only with work that does not depend on an
open answer.

Open decisions form a tree. Put every question whose prerequisites are settled
in one numbered round, each with its recommendation; a question that depends on
an open one waits for the next round. Facts are the lead's job: anything the
repo can answer is looked up (by a subagent if large), never asked. Only
decisions go to the owner.

## 5. Split into sessions

1. **The lead writes the contract first**: the types, the `defineTool`
   schemas, the YAML keys in `config/agents/syndicateSchema.yaml`, the
   migration number. A session never invents a shared interface.
2. **Disjoint file ownership.** Each session owns a list of paths; no two
   write the same file. Contract files are read-only to all of them.
   Migration numbers are assigned by the lead.
3. **Order by dependency.** A consumer starts after its producer is verified.
4. **One purpose per session**, sized to finish and verify in one sitting.

### The session brief

```
Build <piece> of plans/<topic>.md, Phase <n>.
Read first: <wiki docs>, <contract files>. Load skills: <names>.
You own: <paths>. Do not edit: <contract files and every other session's paths>.
In order: <numbered steps>.
Decisions already made: <the plan's answers to schema, paths, key names, edge cases>.
  Anything not listed there and not obvious from the contract: stop and ask, do not choose.
Done means: npx tsc --noEmit and npm test pass; <named acceptance checks> hold;
  the wiki doc for what you changed is updated and npm run wiki:check is clean.
Report: files written, commands run with their output, anything you could not verify.
Do not: commit, push, tag, publish, add a dependency, change the contract,
  touch another session's files.
```

A brief names its acceptance checks by their source (the plan's phase, a test
file), never "make it work".

## 6. Verify each piece as the lead

A session's report is a claim. Before accepting it:

1. Run the gates in `commit-review` §3 yourself and read the output.
2. Read the diff against the brief's ownership list; anything outside it is a finding.
3. Run `commit-review`, then `security-final-check`.
4. A finding one agent raised is handed to a different fresh agent to disprove:
   give it the artifact and the contract it must meet, not the finder's
   conclusion or reasoning; it re-reads every cited line itself. A malformed
   answer is discarded and re-run, not repaired. Unrefuted findings are
   reported; refuted ones are dropped with a line saying why. A one-session
   piece too small to have fanned out skips this.

A piece that fails goes back to its session with the failing check quoted.

## 7. Merge in order, then prepare the release

Merge in dependency order, re-running the gates after each. Update the plan
file's phase status and fill **Baseline** with measured results. At the
release gate: the version bump and `CHANGELOG.md` entry (`package-surface`),
then the network. Two workspace skills cover that — `active-work-inventory`
(every branch, worktree and session accounted for before a release) and
`lyceum-sync` (every mirror of a fact in melchizedek-deploy, melch-app, melch
and lyceumagents). They live in `~/Desktop/Git/.claude/skills/` and load only
in a session rooted at `~/Desktop/Git`; from a session rooted here, read their
`SKILL.md` files directly.

## What holds at every stage

- The contract changes only through the lead, and every session is told.
- A convention the work creates is written into its wiki doc and its skill in the same change.
- An unanswered owner question is listed, never guessed and presented as decided.
- Scratch files are deleted when the work is done.

## Never

- Start building before the plan gate, or treat an earlier approval as covering a later gate.
- Give two sessions the same file, or let a session edit a contract file.
- Report a phase done on the strength of a session's own report.
- Push to `main`, tag, run `npm stage approve` or `npm publish` without the owner's word at that gate.
- Hide what was not verified.
