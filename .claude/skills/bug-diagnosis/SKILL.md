---
name: bug-diagnosis
description: Diagnosing something broken, failing, flaky or behaving unexpectedly in melch-ai, including when an error or code is pasted into the message — a red command first, then shrink, rank hypotheses, lock it down as a test. Use before theorising about a failure.
metadata:
  internal: true
---

# Bug diagnosis — a red command before a theory

This skill owns no source files. Diagnosis has not started until you can name
one command, already run once, that fails on this exact symptom and would pass
once it is fixed: deterministic, fast, runnable by you. Reading code to form a
theory before that command exists is the failure this skill prevents.

## 1. Get a red command, cheapest first

| Symptom | Red command |
|---|---|
| a type error or a wrong shape | `npx tsc --noEmit` |
| one test, or one case | `node --disable-warning=DEP0040 --experimental-strip-types --import ./tests/helpers/isolateLocalState.ts --test tests/<name>.test.ts`, narrowed with `--test-name-pattern='<case>'` |
| the whole offline suite | `npm test` |
| a turn going wrong (loop, delegation, tools, streaming) | a case in `tests/syndicateTurn.test.ts` driven by `ScriptedModel` (`tests/helpers/scriptedModel.ts`): the script is the provider's reply, so the turn is deterministic |
| a request or response over HTTP | `tests/a2aServer.test.ts` and its neighbours (`a2aCancel`, `approvalsA2a`, `filePartsA2a`, `questionsA2a`) |
| a stored session or ledger row that no longer reads | a case over `tests/fixtures/sessions` via `tests/helpers/sessionFixtures.ts` |
| the schema, a migration, the Postgres adapter | `tests/embeddedPostgres.test.ts` (PGlite, offline, applies every migration twice). Against a real server: `TEST_DATABASE_URL=… node --disable-warning=DEP0040 --experimental-strip-types --test tests/postgresStorage.test.ts` |
| a wiki doc, the graph or a link | `npm run wiki:check` |
| a YAML key or the generated schema | `npm run schema:gen`, then `git diff config/agents/syndicate.schema.json` |
| what the package ships | `npm run build && npm pack --dry-run` |
| a regression with a known good commit | `git bisect run <one of the commands above>` |

Timing that depends on a delay: use `tests/helpers/virtualClock.ts`, never a
real sleep. If nothing above reproduces it, write the smallest new failing
test first; that is the red command.

## 2. Shrink it

Remove inputs, YAML keys, tools, subagents and steps one at a time, re-running
after each, until removing anything turns it green. What is left is the bug.

## 3. Rank hypotheses

Write several, each with a prediction that would prove it wrong; test the
cheapest first. A hypothesis with no such prediction is a guess.

## 4. Tag debug output

Every temporary print carries one unique prefix (for example `DBG-<topic>:`)
so cleanup is one grep. Never print a key, a header or a whole request
(`secrets-hygiene`).

## 5. Lock it down

The red command becomes the regression test `commit-review` check 4 asks for,
in `tests/`, failing before the fix and passing after. If the bug has no place
to be tested, say so: that is a finding about the structure, not a reason to
skip the test.

## 6. Done

The command is green, `npx tsc --noEmit` and `npm test` pass, every tagged log
is gone (`git grep DBG-`), and the cause, not the symptom, is stated in one
sentence. Then `sync-wiki` and `commit-review`.

## Traps in this repo

- **Live providers are billed and non-deterministic.** `npm run parity`,
  `npm run demo:models`, `npm run demo:direct`, every `npm run syndicate:*` and
  `npm run capstone:eval` call real models. Never use one as a red command, and
  never run one to "see if it still happens" without the owner's yes. Replace
  the provider with a `ScriptedModel`.
- **The environment leaks in.** Run tests the way `npm test` does, with
  `--import ./tests/helpers/isolateLocalState.ts`; a local ChatGPT sign-in or a
  key in `.env` changes which provider ids resolve (ADR 0126).
- **Nothing that writes to a real database.** `npm run db -- apply`,
  `db:purge`, `sessions:prune`, `telemetry:prune` and `telemetry:replay` act on
  whatever `DATABASE_URL` or the Supabase credentials point at. Reproduce on
  PGlite instead.
- **A flaky test is a finding**, not a retry: find the race or the real timer.
