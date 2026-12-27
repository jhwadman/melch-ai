---
type: subsystem
title: Memory architecture
description: Session transcripts distilled into typed, supersedable facts with hybrid vector recall — siloed per user, erasable per scope across every store, resilient to malformed extractions.
tags:
  - memory
  - supabase
generated:
  by: claude-code/claude-fable-5
  at: 2026-07-26
sources:
  - resource: lib/memory/supabaseMemoryService.ts
  - resource: lib/runtime/memoryService.ts
  - resource: lib/tools/memoryTools.ts
  - resource: lib/memory/README.md
  - resource: lib/memory/providers.ts
  - resource: lib/memory/store.ts
  - resource: lib/memory/erase.ts
  - resource: lib/storage/postgres/index.ts
  - resource: lib/session/transcript.ts
  - resource: tests/fixtures/sessions/scenarios.ts
  - resource: tests/sessionFixtures.test.ts
  - resource: tests/geminiNativeTools.test.ts
---

# Memory architecture

Long-term memory is `SupabaseVectorMemoryService`, backed by one Postgres table (`adk_memory_facts`, created by `db/migrations/0001_base.sql` and reproduced on the [schema page](/memory/schema.md)) with pgvector embeddings (768 dims by default). It implements the engine's own `MemoryService` ([sessions and events](/memory/sessions.md)), whose `ingest` and `search` hold the logic. The turn runner's ingestion, the native loop and the engine's memory tools call them, and the A2A server and the REPL hand the turn runner the service as it is ([ADR 0059](/decisions/0059-memory-on-the-engines-own-interfaces.md), [ADR 0080](/decisions/0080-surfaces-on-the-engines-own-interfaces.md)).

## What computes it

Extraction and embeddings are configured per deployment ([ADR 0020](/decisions/0020-memory-contract.md)), in `lib/memory/providers.ts`:

| Variable | Default | Effect |
|---|---|---|
| `MEMORY_EXTRACTION_MODEL` | `gemini-4-hydrogen` | Any model id. It runs through the same adapter an agent with that id would, so every provider and the gateway work, and each call is an `llm.request` span in the ledger. |
| `MEMORY_EMBEDDING_PROVIDER` | `gemini` | `gemini`, `openai`, `ollama`, or `openai-compatible` (any `POST /embeddings` endpoint: Azure, LiteLLM, an internal proxy). With no key for `gemini` or `openai`, or under `MODEL_GATEWAY_PREFER=gateway`, the embedder goes through the configured gateway's `/embeddings` when it carries the same model (Vercel: `google/gemini-embedding-001`, `openai/text-embedding-3-small`, `dimensions` honoured; OpenRouter: OpenAI's only), so the vectors stay the model's own ([ADR 0146](/decisions/0146-gateway-search-and-embeddings.md)). On OpenRouter with no Gemini key the documented answer is `MEMORY_EMBEDDING_PROVIDER=openai` (`text-embedding-3-small` at 768), with the re-embed caveat below; `npm run doctor`'s `memory` line says what would embed, from `embedderPlan` ([ADR 0147](/decisions/0147-memory-embedder-recorded-and-doctored.md)). |
| `MEMORY_EMBEDDING_MODEL` | `gemini-embedding-001` / `text-embedding-3-small` / `nomic-embed-text` | Per provider. |
| `MEMORY_EMBEDDING_DIMENSIONS` | `768` | Must equal the vector column it was created with; a returned vector of another length is refused. |
| `MEMORY_EMBEDDING_BASE_URL` | `https://api.openai.com/v1` / `http://localhost:11434/v1` | Required for `openai-compatible`; overrides the OpenAI or Ollama endpoint. |
| `MEMORY_EMBEDDING_API_KEY` | — | The key for `openai-compatible`. The `openai` provider uses `OPENAI_API_KEY`. |

The ledger's semantic search (the `embed` command of `scripts/telemetry_admin.ts`) uses the same embedder, so both vector columns stay comparable. A deployment that sets nothing uses Gemini for both, on the server's own key (`GOOGLE_GENAI_API_KEY` or `GEMINI_API_KEY`). Memory always runs on server keys, never on an A2A caller's `X-API-Key`.

On Vertex AI, `gemini-embedding-001` is embedded through `:predict`, by a private method of `@google/genai` (`embedOne` in `lib/memory/providers.ts`): the SDK's public `embedContent` calls `:embedContent`, which the `global` location is reported to answer with a 404 (googleapis/js-genai#2292). Other Gemini embedding models go through `embedContent`.

## Where it is stored

The memory logic runs on a `MemoryStore` (`lib/memory/store.ts`), the five database operations it needs: existing facts, nearest facts, insert, retire, delete. There are two implementations over the same table and the same `match_memory_facts` function:

- **Supabase**, over its REST client.
- **Direct Postgres** (`lib/storage/postgres`, [ADR 0021](/decisions/0021-postgres-first-storage.md)), on any Postgres with pgvector.

`postgresStorage({ connectionString })` also provides sessions, A2A tasks and erase on the same connection:

- **Sessions** are stored one row per event in `adk_session_events`, so two turns on one conversation both land. An event whose id the session already holds replaces its row. The session service implements the engine's own session interface on those rows ([sessions and events](/memory/sessions.md)).
- **A2A tasks** in `adk_a2a_tasks` are scoped to their owner and shared by every instance.
- **`erase(scopeKey)`** removes a scope's facts and ingestion markers, conversations (sub-agent rows included), ledger rows, A2A tasks on a whole-scope erase, its task-tool list, and the third-party tokens held for its tools (every app's, or on a namespace erase that namespace's own, migration 0013) in one transaction (`melchizedek_erase_scope`). A namespace erase keeps a ledger row or task only when its conversation is still live in another namespace, so conversations whose sessions expired are erased too (migration 0011).

The Supabase path erases through the same database function (`lib/memory/erase.ts`). Conversations are kept seven days after their last update (`expire_at`); `melchizedek_prune_sessions()` deletes expired ones, nightly under pg_cron or by `npm run sessions:prune`.

The suite `tests/postgresStorage.test.ts` runs all of it against a real Postgres when `TEST_DATABASE_URL` is set.

### Stored event shape

A stored event is the `Event` JSON ADK stored, which the engine writes and reads as `TurnEvent`, and the rows already in `adk_sessions.events` and `adk_session_events` are never migrated. The two stores hold it in different forms. The Supabase service passes each event through `trimEventForStorage` (`lib/session/transcript.ts`): a `thoughtSignature` on a function call becomes Gemini's skip value, and other signatures are dropped. A tool result over 2,000 characters keeps its `id` and `name`, so it stays paired with its call, but its `response` becomes `{ "elided": "<size> chars dropped before storage — …" }`, with the size in en-US digit grouping (`2,563`) whatever the server's locale. The Postgres adapter keeps the event verbatim. A DELEGATE subagent writes its own row, keyed by its name as `app_name` with the conversation's session id. A plan-dispatch classifier runs in a throwaway in-memory lane and writes nothing. The engine's own type for a stored event is `TurnEvent`, which reads both forms, and its session and memory interfaces are described in [sessions and events](/memory/sessions.md).

An orchestrator outside plan-dispatch reads its stored session unprojected, so its next turn's prompt replays earlier tool calls and their results as stored. From a trimmed row, the model receives the elision marker in place of the result.

`tests/fixtures/sessions/` freezes these shapes as ADK wrote them, so the engine can be shown to read and resume the conversations production already holds. There are eight fixtures: a DELEGATE turn, a plan-dispatch turn, an open approval, an open `ask_user` question, a workflow paused at an `ask_user` node, a Gemini turn with a `thoughtSignature` on a function call, a two-turn conversation, and a tool result over 2,000 characters with an answer read from it. The signature and the long result are frozen in both stored forms, because trimming rewrites them. The fixtures are data: ADK wrote them, ids and timestamps normalized (`scenarios.ts` describes each), and nothing regenerates them. What ADK sent a model, the order its workflow stored events in and the errors it failed with are frozen beside them in `tests/fixtures/adk-reference`, recorded by the parity suites themselves ([ADR 0108](/decisions/0108-adk-reference-recorded-by-the-parity-suites.md)). `tests/sessionFixtures.test.ts` parses each fixture, finds the open approval and question with `pendingApproval` and `pendingQuestion`, and resumes the approval, the question, the paused workflow and each completed conversation from the stored events alone, the long result from both forms.

## Write path

`ingest` serializes the session's events, then a low-temperature extraction model distills them into one-line records:

```
[TAG | date: | source: | status: | keys: ] fact text
```

Eight tags (`FACT`, `PREFERENCE`, `DECISION`, `ACTION`, `CONTEXT`, `INSIGHT`, `CORRECTION`, `EPISODE`); notable extraction rules: units never rounded, relative dates converted to absolute, the model's own training knowledge never stored, unresolved contradictions store **both** sides, exactly one `EPISODE` narrative per transcript. Malformed lines are dropped — a bad extraction must never poison the store. The extraction call thinks at `low` effort under a 16384-token cap (`modelExtractor`, `lib/memory/providers.ts`); the cap covers thinking on a thinking model. A call that reaches it drops its unfinished last line, which could still parse as a whole record, and logs a warning.

A correction retires stored rows that are semantically close to its `supersedes` quote and share an index key with it. A key many records share (a domain word, the person's name) therefore widens what one correction retires, and a record that bundles several facts loses all of them when one changes: a syndicate's `memory_extraction_rules` keep keys specific and one fact per record ([Patient Advocate](/agents/patient_advocate.md)).

The A2A server ingests after every completed task, so each session would otherwise be re-read every turn. Three guards keep a fact from being stored twice:

- **One embedding model per store** (migration 0023, [ADR 0147](/decisions/0147-memory-embedder-recorded-and-doctored.md)): `melchizedek_memory_embedder` holds the provider, model and dimension the store's vectors come from, written by the service on its first successful commit (`recordEmbedder`, never overwritten) and read at start (`verifyEmbedderModel`, beside the dimension check). A different model, even at the same dimension, is refused with the recorded one named and the two ways out: set the embedder back, or re-embed every fact with `npm run memory -- reembed` (`lib/memory/reembed.ts`, [ADR 0148](/decisions/0148-search-budget-and-reembed.md)): a dry run by default, `--yes` to write; it walks the facts in id order one page at a time (`listFacts`), writes each page's vectors back (`updateEmbeddings`), and overwrites the record last (`setEmbedder`, `melchizedek_memory_set_embedder`), under an advisory lock on a direct connection, so an interrupted run leaves the old record and the service keeps refusing. A gateway's spelling of the same model (`google/gemini-embedding-001`) is the same model: the last path segment is compared (`sameEmbeddingModel`). A store with no record yet is not refused.
- **A processed marker per session** means each turn is distilled once. It is stored (`melchizedek_memory_ingest`, migration 0007) and advances in the same transaction as the facts and their supersessions (`melchizedek_memory_commit`), so a restart re-reads nothing.
- **Exact duplicates** under the same user key are skipped.
- **Semantic duplicates** are skipped too: an active record with the same tag at cosine ≥ 0.93.

Each step throws on failure and the commit is one transaction, so a failed extraction, embedding or insert leaves the turns pending for the next task, with nothing half-stored. At boot the server refuses an embedder whose vector size differs from the stored column.

## Supersession

A `CORRECTION` record carries a quote of what it supersedes. The service embeds that quote, vector-searches the user's rows, and soft-retires a match at cosine ≥ 0.85 — or ≥ 0.6 when the two records share an index key. Retired rows keep `status='superseded'` and a pointer to their corrector, so history stays inspectable, and recall rewrites their header to say so — a retired fact can never masquerade as current state.

## Recall

`search` is hybrid: pgvector cosine (top 24 via the `match_memory_facts` RPC), then in-process re-ranking — boosts for index-key hits (+0.12), year (+0.08) and month (+0.10) matches parsed from the query, and active status (+0.05) — sliced to 10. Agents reach it by declaring `load_memory` / `preload_memory` in YAML with `memory_system: "long-term"`. Both are the engine's own tools (`lib/tools/memoryTools.ts`, [tool contracts](/tools/tool-contracts.md)):

- `preload_memory` searches with the first text part of the message that started the run and writes the recalled facts into the request's `turnNotes` before each request, inside a `<PAST_CONVERSATIONS>` block. A syndicate's `memory_preload_queries` (at most 8, long-term only) add standing recall: on a preload, each query's top records not already recalled follow the message's own, up to 2 per query (`nativeMemory` and `mergePreload`, `lib/runtime/nativeTurn.ts`). The standing queries run once per silo per turn, and one that fails costs only its own records; `load_memory` never gets them ([ADR 0156](/decisions/0156-standing-preload-queries.md)). The notes go after the history, not into the system prompt, so the prefix the provider caches is the same request to request ([ADR 0151](/decisions/0151-a-stable-prefix-and-automatic-cache-control.md)).
- `load_memory` searches with a query the model chooses and returns the facts as text, and while the run has memory it adds a note to the instruction saying so.

The [Gemini adapter](/models/gemini-adapter.md#from-the-native-step) receives `load_memory` as a function declaration, its note in the system instruction and `preload_memory`'s block as the last text of the last user content; `tests/geminiNativeTools.test.ts` runs a session in which Gemini calls `load_memory` and answers from the facts it returns.

Both search through the tool context's `searchMemory`, bound to the run's own `<appName>/<userId>` silo, so a query chooses what to recall and never whose. A model reads the same declaration, note, results and block that ADK's tools of the same names produced.

## Boundaries

Every row is siloed by `user_key = appName/userId`, where `appName` on the A2A server is the syndicate's `memory_namespace` (else `melchizedek-a2a`). `namespacedMemoryService` pins that namespace on every search and ingestion, through either interface's names, so a subagent whose session is filed under its agent path reads and writes the root syndicate's silo.

A long-term syndicate's `memory_namespace` is its file's base name plus a short generated identifier (for example `support_triage.k3f9q2a8`, `lib/memory/namespace.ts`), written once into the named files by `npm run doctor -- --fix-namespaces <file>` and never recomputed, so renaming or copying a syndicate never moves or merges its memory. Two syndicates share memory only by declaring the same namespace; the doctor flags a long-term syndicate with none (its facts go to the server-wide `melchizedek-a2a`) and a namespace held by more than one syndicate. Per syndicate, `memory_extraction_model` overrides `MEMORY_EXTRACTION_MODEL`, and `memory_retention_days` (which requires the syndicate's own `memory_namespace`) has the A2A server delete that namespace's older facts when it first loads the syndicate and daily after (`melchizedek_prune_memory`).

Erasure comes in two sizes. The A2A server's `DELETE /memory` and `erase(scopeKey)` remove a scope from every store: facts, sessions, ledger rows, A2A tasks and tool credentials ([A2A](/protocols/a2a.md), [ADR 0072](/decisions/0072-tool-credentials-sealed-per-user.md)). `deleteUserMemory(userKey)` removes one user key's facts only, leaving sessions and the ledger in place. Both **throw** on failure rather than silently doing nothing. How the whole framework fits around this: [architecture](/overview/architecture.md).

Memory's extraction and embedding providers are their own choice (`MEMORY_EXTRACTION_MODEL`, `MEMORY_EMBEDDING_PROVIDER`), Gemini by default whatever the agents run on, so a syndicate's transcripts can reach a provider its agents do not use. The A2A server says so once per long-term syndicate at load (`memoryCrossesProviders` in `lib/memory/providers.ts`), naming the providers and the two variables; DOCUMENTATION's "Where your data goes" lists every destination and its retention.
