# Melchizedek — Semantic Long-Term Memory Architecture

How `SupabaseVectorMemoryService` implements the long-term memory pipeline,
and — critically for anyone deploying an agent to real users — how memory is
**siloed per user** and **erased on request**.

> Historical note: earlier versions of this pipeline ran on Firestore /
> Vertex AI Vector Search. The implementation is now **Supabase Postgres +
> pgvector** end-to-end (see `supabaseMemoryService.ts`); session state
> lives in the same database (`adk_sessions`).

## 1. The goal

Raw conversation histories grow linearly; token counts explode and early
context falls out of the attention window. Melchizedek instead compresses
past conversations into discrete **structured memory records**, embeds
them as vectors, and retrieves the most relevant records when a new query
arrives — RAG over the agent's own experience, with enough structure that
the record can be **evolved** (corrected, superseded, contradicted) rather
than only appended to.

## 2. The record format

Each stored record is one structured line — the whole line is embedded, so
its dates, units, and sources all participate in semantic recall:

```
[TAG | date: YYYY-MM-DD | source: <who asserted it> | status: active|historical | keys: k1, k2] record text
```

- **TAG** — `[FACT]`, `[PREFERENCE]`, `[DECISION]`, `[ACTION]`,
  `[CONTEXT]`, `[INSIGHT]`, `[CORRECTION]`, or `[EPISODE]` (one narrative
  session summary per ingestion — the semantic thread between discrete
  records).
- **date** — the date the record is *about*, converted from relative to
  absolute at write time ("last Tuesday" is stored as its YYYY-MM-DD).
- **source** — who asserted it: the user, a named clinician/counterparty,
  a document, a report. The model's own general knowledge is never stored.
- **status** — `active` or `historical`; a third value, `superseded`, is
  applied by the store itself when a later correction retires the row.
- **keys** — 1–5 lowercase entity index terms (names, medications,
  metrics, topics) connecting the record to future queries.
- **supersedes** (corrections only) — a short quote of the outdated claim,
  used to find and retire the old row.
- **Values keep their units** exactly as stated ("25 mg twice daily",
  "1.4 mg/dL") — never rounded or restated from model knowledge.
- **Unresolved contradictions are kept, not resolved**: both records are
  stored plus a `[CONTEXT]` record naming the conflict (key:
  `contradiction`). Silently picking a side would falsify the record.

The header fields are also parsed into dedicated columns (`tag`,
`fact_date`, `source`, `status`, `keys`, `superseded_by`) so recall can use
more than similarity (see Phase 2). Schema: the numbered migrations in
[`db/migrations/`](../../db/migrations/), installed and upgraded by
`npx melchizedek-agents db apply` (or `print`, for the SQL editor).

## 3. The core pipeline

### Phase 1: Ingestion (`addSessionToMemory`)

Triggered on CLI `exit`/`SIGINT`, after CLI one-shot invocations, and (on
the A2A server) after every completed task:

1. **Serialization** — session events (user prompts, orchestrator
   responses) are flattened into a text transcript.
2. **Record extraction** — the transcript goes to the extraction model
   with `FACT_EXTRACTION_PROMPT`, which distills structured records in the
   format above (discarding filler, converting dates, preserving units,
   attributing sources). Malformed lines are dropped, never stored. The
   call thinks at `low` effort under a 16384-token cap that covers
   thinking; a call that reaches the cap drops its unfinished last line
   and logs a warning.
3. **Embedding** — each record line is embedded individually by the
   configured embedder (default `gemini-embedding-001` at **768
   dimensions**; see `lib/memory/providers.ts`) (embedding whole
   transcripts produces "muddy" averaged vectors; single records produce
   sharp semantic clusters).
4. **Storage** — record + vector + parsed columns are inserted into
   `adk_memory_facts`, tagged with the **`user_key`** (see §4). Inserts
   are **deduplicated** against records already stored for that key, so
   re-ingesting the same conversation (which stateless A2A callers do
   every turn) never duplicates rows.
5. **Supersession** — each `[CORRECTION]` record then retires the rows it
   corrects: the `supersedes` quote is embedded and similarity-searched
   against the user's active rows; candidates that are semantically close
   *and* share an index key (or are near-exact matches) are marked
   `status='superseded'` and linked via `superseded_by`. Retired rows are
   kept, not deleted — the record's history stays inspectable.

### Phase 2: Retrieval (`searchMemory`)

Recall is **hybrid** — three channels connect a query to the history:

1. **Similarity** — the query is embedded and the `match_memory_facts`
   RPC runs a cosine KNN search **filtered by `user_key` inside the
   database**, returning a candidate pool (top 24) with the structured
   columns.
2. **Index keys** — candidates whose `keys` appear in the query text are
   boosted (the "metoprolol" question finds the metoprolol records even
   when phrasing diverges).
3. **Dates** — candidates whose `fact_date` matches a month/year named in
   the query are boosted ("the March labs" finds `2026-03` records).

Active records get a rank boost over retired ones; superseded records that
still surface are **relabeled** (`status: SUPERSEDED by a later
correction`) so an outdated claim can never masquerade as current state.
The top 10 re-ranked records reach the agent through the engine's own
memory tools (`lib/tools/memoryTools.ts`, ADR 0059): `preload_memory`
writes them into the instruction before each request (automatic), and
`load_memory` returns them for a query the model chooses (explicit tool
call). Both read the run's own silo only, and say to the model exactly
what ADK's tools of the same names said. A syndicate's
`memory_preload_queries` add standing recall to the preload only: each
query's top 2 records not already recalled follow the message's own, so
what every answer needs (a patient's allergies, a client's preferences)
reaches the agent however the question is worded (ADR 0156).

## 4. Multi-user siloing (read this before deploying to real users)

Every fact and every session row is keyed by:

```
user_key = {appName}/{userId}
```

`appName` is the syndicate's `memory_namespace` when it declares one; without
one it is `melchizedek-a2a` on the A2A server and the syndicate's name in the
CLI.

Retrieval is filtered by `user_key` in Postgres, so facts can never cross
keys. **The entire silo therefore depends on `userId` being distinct per
human.** Where `userId` comes from, by entry point:

| Entry point | userId | Silo granularity |
|---|---|---|
| CLI (`syndicate_chat.ts`) | `MELCHIZEDEK_USER_ID` env var, default `local-user` | one bucket per env value — everyone at the terminal shares unless you set it |
| A2A server (shared secret, the server's keys), no header | `default` | one bucket — all end users SHARE memory |
| A2A server + `X-User-Id` | `{X-User-Id}` | **one bucket per end user** — this is the mode for sites/apps |
| A2A server, `A2A_KEY_MODE=byok` | `a2a-{sha256(apiKey)[:16]}`, then `/{X-User-Id}` when sent | one bucket per API key, or per end user beneath it |
| A2A server, `A2A_AUTH=callers`, `jwt` or `header` | the caller's scope (with `/{X-User-Id}` beneath it for `callers`), the token's user claim, or the gateway's header | see [A2A, Identity and keys](../../wiki/protocols/a2a.md) |

### Deploying an agent (e.g. the Patient Advocate) behind a website

The site authenticates its own users, then passes each user's id on every
A2A request:

```bash
curl -X POST https://your-server/patient_advocate/a2a/jsonrpc \
  -H "Authorization: Bearer $A2A_SERVER_SECRET" \
  -H "X-User-Id: user-8f3a2c" \
  -H "Content-Type: application/json" \
  -d '{ "jsonrpc": "2.0", "id": 1, "method": "message/send", ... }'
```

Under `A2A_KEY_MODE=byok` the request also carries `X-API-Key` and
`X-Provider`.

Rules of the header:

- Format: `[A-Za-z0-9._-]{1,64}` — anything else is rejected with 400.
  Use your app's opaque account id, never an email or name (the id appears
  in keys and logs).
- With caller tokens or BYOK the id is **namespaced beneath the caller**
  (its scope, or `a2a-{keyhash}`), so two different callers using the same id
  can never touch each other's silos — a caller can only reach silos it could
  have written. Under one shared secret with the server's keys there is no
  such prefix: any holder of the secret can act as any user.
- **The server trusts the header within the caller's silo.** Authenticate
  your users BEFORE putting their id in it; a site that lets visitors
  choose arbitrary ids has defeated its own siloing.
- Sessions inherit the same `userId`, so conversation resumption is siloed
  identically.

### Erasure (right to be forgotten)

```bash
curl -X DELETE https://your-server/memory \
  -H "Authorization: Bearer $CALLER_TOKEN" \
  -H "X-User-Id: user-8f3a2c"
# → { "deleted": { "memory_facts": 12, "sessions": 3, "turns": 9, "spans": 40,
#                  "payloads": 0, "verdicts": 0, "labels": 0, "tasks": 3,
#                  "memory_markers": 3, "task_tools": 0 } }
```

Erases the calling scope (the scope the authenticator resolved, with
`X-User-Id` nested beneath it) from every store in one transaction: memory
facts, sessions, the telemetry ledger's turns, spans, payloads, verdicts and
labels, durable A2A tasks, the memory ingestion markers, and (on a
whole-scope erase) the caller's task-tool list and jobs. It covers the server's memory namespace;
`?all=1` covers every namespace. A server with no durable storage answers
501. A caller whose scope owns nested end-user scopes and sends no
`X-User-Id` erases its scope and every one beneath it. Budget counters hold
numbers only and are not erased. Programmatic
equivalent: `eraseScope(client, scopeKey)` in `lib/memory/erase.ts`;
`SupabaseVectorMemoryService.deleteUserMemory(userKey)` deletes facts only.

**Scope caveat:** `deleteUserMemory` clears `adk_memory_facts` only. Session
transcripts in `adk_sessions` are a separate store; to erase a user fully use
`DELETE /memory` or `eraseScope` (`npm run db:purge` wipes ALL sessions —
dev only).

### Hand-clearing individual records (`npm run memory`)

Erasure is all-or-nothing and `db:purge` is a sledgehammer; neither helps
when a handful of restatements are crowding the ten slots recall returns.
`scripts/memory_admin.ts` is the per-record tool.

```bash
npm run memory -- list                              # every silo, with counts
npm run memory -- list --silo "<key>"               # the records in one silo
npm run memory -- list --silo "<key>" --dupes       # group likely restatements
npm run memory -- delete --silo "<key>" 59c802a0    # DRY RUN — prints what would go
npm run memory -- delete --silo "<key>" 59c802a0 --yes
npm run memory -- delete --silo "<key>" --all --yes # erase one silo
```

Ids are the short 8-character prefix `list` prints. A prefix matching more
than one record is refused rather than guessed, and every delete is scoped
to `--silo` in the WHERE clause as well as by id — a valid id belonging to
another silo will not match, so a mistyped or pasted id cannot reach into
someone else's memory. Nothing is deleted without `--yes`.

`--dupes` groups records by word overlap within a tag and labels the groups
by letter. It is a **reading aid**, not the semantic check the service uses
at write time, and it deletes nothing on its own say-so.

**Delete, don't retire.** Marking a row `status='superseded'` does not remove
it from recall: `match_memory_facts` filters on `user_key` alone, and status
is applied afterwards in the re-rank, where an active row gets `+0.05` and a
retired one is merely relabelled. A junk record marked superseded still
consumes a candidate slot. Cleaning up means deleting.

### Hardening

Run [`db/hardening.sql`](../../db/hardening.sql) in the Supabase SQL
Editor **before serving real user data**. The A2A server verifies this at
boot: it logs `✓ DB hardening verified` when applied, warns loudly when
not, and **refuses to start a public deployment** (`PUBLIC_URL` set)
without it unless you explicitly opt out with `ALLOW_UNHARDENED_DB=true`.

Understand what each tier buys — this is the part most setups get wrong:

- **Unhardened (default Supabase):** tables in the `public` schema are
  exposed through the auto-generated REST API. With RLS disabled, the
  widely-shared `anon` key can read every transcript and memory fact.
  This is the hole tier 1 closes.
- **Tier 1 (`db/hardening.sql`):** enables RLS with no policies for
  `anon`/`authenticated` (deny-by-default) and revokes their table and
  RPC privileges. The public API paths are now dead ends. **Honest
  limitation:** the Melchizedek server connects with the `service_role`
  key, which *bypasses RLS by design* — tier 1 constrains everyone except
  the server itself. Application-level `user_key` scoping remains the
  server's silo.
- **Tier 2 (commented template at the bottom of `db/hardening.sql`):** a
  dedicated `melchizedek_app` Postgres role bound by RLS policies scoped
  to `current_setting('app.user_key')`, set per transaction. This
  constrains the server too — buggy application code physically cannot
  read across silos. It requires connecting via a direct Postgres role
  rather than the service-role REST client, so it's a deliberate
  architecture step, not a paste-and-done.
- **Beyond:** when tenants are organizations rather than individuals,
  prefer a database (or Supabase project) per tenant.

Never ship the `service_role` key to a browser or mobile client under any
tier. It belongs to the server environment only.

## 5. Gotchas

- **Embedding dimensionality is a hard coupling.** `embedding vector(768)`
  in the table schema must match `MEMORY_EMBEDDING_DIMENSIONS` (default
  768). The embedder refuses a vector of any other length. Changing the
  embedding model needs every stored row re-embedded: `npm run memory --
  reembed` (a dry run unless `--yes`).
- **Structured columns require the v2 schema.** Inserts write `tag`,
  `fact_date`, `source`, `status`, `keys` — a database still on the v1
  table shape will reject them. Run `npx melchizedek-agents db apply` before
  upgrading the code.
- **Extraction is lossy and costs one model call per ingestion.** What the
  extractor discards is gone; what it stores wrong persists wrong. On the
  A2A server, ingestion runs after the reply is delivered so it never adds
  user-visible latency.
- **Memory bills the operator.** Extraction and embeddings run on the
  server's keys, never the caller's BYOK key; memory is infrastructure,
  like tools. Which provider they use is the deployment's choice
  (`MEMORY_EXTRACTION_MODEL`, `MEMORY_EMBEDDING_PROVIDER`; see
  `lib/memory/providers.ts`). By default both are Gemini on
  `GOOGLE_GENAI_API_KEY`.
