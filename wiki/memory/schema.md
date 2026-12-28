---
type: schema
title: Memory & telemetry schema
description: "The Postgres DDL shipped in db/, verbatim and in install order: the 30 numbered migrations (0001_base to 0030_gemini_flash_2027_pricing), the telemetry ledger, the row-level-security hardening and the memory_v2 upgrade."
tags:
  - schema
  - postgres
  - supabase
  - memory
generated:
  by: process:wiki-build
  at: 2026-12-27
sources:
  - resource: db/migrations/0001_base.sql
  - resource: db/migrations/0002_erase_scope.sql
  - resource: db/migrations/0003_postgres_storage.sql
  - resource: db/migrations/0004_usage.sql
  - resource: db/migrations/0005_agent_registry.sql
  - resource: db/migrations/0006_task_leases.sql
  - resource: db/migrations/0007_memory_commit.sql
  - resource: db/migrations/0008_memory_retention.sql
  - resource: db/migrations/0009_task_queue.sql
  - resource: db/migrations/0010_erase_complete.sql
  - resource: db/migrations/0011_erase_expired.sql
  - resource: db/migrations/0012_audit_log.sql
  - resource: db/migrations/0013_tool_credentials.sql
  - resource: db/migrations/0014_durable_runs.sql
  - resource: db/migrations/0015_model_pricing.sql
  - resource: db/migrations/0016_span_tree.sql
  - resource: db/migrations/0017_cache_pricing.sql
  - resource: db/migrations/0018_queue_view.sql
  - resource: db/migrations/0019_deepseek_kimi_pricing.sql
  - resource: db/migrations/0020_embedding_flash_grok_pricing.sql
  - resource: db/migrations/0021_correct_gemini_flash_grok_rates.sql
  - resource: db/migrations/0022_typesafe_jev_pricing.sql
  - resource: db/migrations/0023_memory_embedder.sql
  - resource: db/migrations/0024_image_model_pricing.sql
  - resource: db/migrations/0025_task_claim_token.sql
  - resource: db/migrations/0026_run_key.sql
  - resource: db/migrations/0027_gemini_4_pricing.sql
  - resource: db/migrations/0028_gemini_4_neon_pricing.sql
  - resource: db/migrations/0029_gemini_decision_pricing.sql
  - resource: db/migrations/0030_gemini_flash_2027_pricing.sql
  - resource: db/telemetry.sql
  - resource: db/hardening.sql
  - resource: db/memory_v2.sql
---

# Memory & telemetry schema

The generated sections below are the db/ files verbatim: the numbered migrations in `db/migrations/`, the optional telemetry ledger, the hardening, and a legacy upgrade script. `npm run db -- apply` (the `melchizedek-db` bin; `print` emits the same SQL for the Supabase SQL Editor) runs the migrations in order, then `db/hardening.sql`; with `--telemetry`, `db/telemetry.sql` and the hardening again. Every migration is idempotent and records itself in `melchizedek_schema_version`. The same SQL runs on Supabase or on any Postgres with pgvector ([ADR 0021](/decisions/0021-postgres-first-storage.md)).

`adk_agent_registry`, which `registry:<id>` and `A2A_REGISTRY_AGENTS` load agent configs from, is created by migration `0005_agent_registry` together with its append-only `adk_agent_registry_versions` history; the hardening locks it down like every other table. The server reads it over `DATABASE_URL` when that is set and over the Supabase API otherwise; `lib/registry.ts` publishes, rolls back and retires through either, calling the migration's own `melchizedek_registry_publish` and `melchizedek_registry_activate` ([ADR 0150](/decisions/0150-the-registry-follows-database-url.md)).

## Token counts in the ledger

Every adapter's final is charged and stored through one function, `usageToMetadata` (`lib/models/genaiMapping.ts`), so the ledger's token columns mean the same on every provider: `output_tokens` (and `llm.tokens.output`, the turn's output charge) exclude thinking, and `thinking_tokens` (`llm.tokens.thinking`) carry it, so output plus thinking is the provider's own output count. The split comes from the contract's `thinkingTokens`: Gemini's `thoughtsTokenCount`, the Responses `output_tokens_details.reasoning_tokens` (GPT, Grok) and the chat-completions `completion_tokens_details.reasoning_tokens` (Kimi, the gateways). Anthropic and Ollama report no split, so their whole output is `output_tokens` and `thinking_tokens` is 0. For example, a Kimi call of 40 completion tokens, 25 of them reasoning, records 15 and 25. Rows written before 0.20.0 for GPT, Grok, Kimi and the gateways count the reasoning inside `output_tokens` too; a query comparing output across that boundary subtracts `thinking_tokens` from those rows. `tests/nativeLedgerCounts.test.ts` pins the counts per provider family.

<!-- wiki:generated section="migration-0001_base" source="db/migrations/0001_base.sql" -->
## Migration 0001_base

```sql
-- ============================================================================
-- 0001_base.sql — the base schema: sessions and long-term memory.
--
-- Migrations in db/migrations/ run in filename order, then db/hardening.sql
-- (required before serving real users), then optionally db/telemetry.sql
-- (and hardening.sql again). `npx melchizedek-db apply` does exactly that;
-- `print` emits the same SQL to paste into the Supabase SQL Editor.
--
-- Every statement is idempotent: re-running a migration changes nothing
-- already in place, so this file is also the upgrade path from any earlier
-- layout (it subsumes db/memory_v2.sql). Each migration records its own
-- number in melchizedek_schema_version as its last statement.
--
-- The vector width (768) must equal EMBEDDING_DIMENSIONS in lib/config.ts.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS vector;

-- ── 1. Sessions ──────────────────────────────────────────────────────────────
-- One row per conversation. `id` is the composite `{appName}:{userId}:{sessionId}`
-- (TEXT, not UUID), which isolates parallel subagents sharing one session id.
CREATE TABLE IF NOT EXISTS adk_sessions (
  id TEXT PRIMARY KEY,
  app_name TEXT NOT NULL,
  user_id TEXT NOT NULL,
  state JSONB DEFAULT '{}'::jsonb,
  events JSONB DEFAULT '[]'::jsonb,
  last_update_time BIGINT,
  expire_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Retention: every write pushes expire_at seven days out, so a conversation
-- idle for seven days expires. The prune below deletes expired rows.
CREATE INDEX IF NOT EXISTS adk_sessions_expire_idx ON adk_sessions (expire_at);
CREATE INDEX IF NOT EXISTS adk_sessions_user_idx ON adk_sessions (app_name, user_id);

-- ── 2. Long-term memory ──────────────────────────────────────────────────────
-- Structured records: every fact carries its date, source, active/superseded
-- status and entity keys alongside the embedding (lib/memory/README.md).
CREATE TABLE IF NOT EXISTS adk_memory_facts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_key TEXT NOT NULL,
  fact TEXT NOT NULL,
  embedding vector(768),
  tag TEXT,
  fact_date DATE,
  source TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  keys TEXT[] NOT NULL DEFAULT '{}',
  superseded_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Older layouts: add the structured columns where they are missing.
ALTER TABLE adk_memory_facts
  ADD COLUMN IF NOT EXISTS tag TEXT,
  ADD COLUMN IF NOT EXISTS fact_date DATE,
  ADD COLUMN IF NOT EXISTS source TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS keys TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS superseded_by UUID;

-- Every query filters on user_key first; per-user sets are small, so an
-- exact scan within the silo is the dependable plan. The HNSW index serves
-- the large-silo case and, unlike an IVFFlat index built on an empty
-- table, needs no training data. (An existing IVFFlat index from an older
-- layout keeps working; drop it once this one exists if you like.)
CREATE INDEX IF NOT EXISTS adk_memory_facts_user_idx ON adk_memory_facts (user_key);
CREATE INDEX IF NOT EXISTS adk_memory_facts_embedding_hnsw_idx
  ON adk_memory_facts USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS adk_memory_facts_keys_idx ON adk_memory_facts USING gin (keys);
CREATE INDEX IF NOT EXISTS adk_memory_facts_date_idx ON adk_memory_facts (user_key, fact_date);

-- ── 3. Recall RPC ────────────────────────────────────────────────────────────
-- filter_user_key is REQUIRED: a NULL key would return every user's facts.
-- Every earlier signature is dropped first (Postgres overloads by argument
-- list; a leftover overload makes the call ambiguous).
DROP FUNCTION IF EXISTS match_memory_facts(vector, int, text);
DROP FUNCTION IF EXISTS match_memory_facts(vector, text, int);

CREATE OR REPLACE FUNCTION match_memory_facts (
  query_embedding vector(768),
  filter_user_key text,
  match_count int DEFAULT 10
) RETURNS TABLE (
  id UUID,
  user_key TEXT,
  fact TEXT,
  tag TEXT,
  fact_date DATE,
  source TEXT,
  status TEXT,
  keys TEXT[],
  created_at TIMESTAMPTZ,
  similarity float
)
LANGUAGE plpgsql
AS $$
BEGIN
  IF filter_user_key IS NULL THEN
    RAISE EXCEPTION 'filter_user_key is required';
  END IF;
  RETURN QUERY
  SELECT
    adk_memory_facts.id,
    adk_memory_facts.user_key,
    adk_memory_facts.fact,
    adk_memory_facts.tag,
    adk_memory_facts.fact_date,
    adk_memory_facts.source,
    adk_memory_facts.status,
    adk_memory_facts.keys,
    adk_memory_facts.created_at,
    1 - (adk_memory_facts.embedding <=> query_embedding) AS similarity
  FROM adk_memory_facts
  WHERE adk_memory_facts.user_key = filter_user_key
  ORDER BY adk_memory_facts.embedding <=> query_embedding
  LIMIT match_count;
END;
$$;

-- ── 4. Session retention ─────────────────────────────────────────────────────
-- Deletes conversations whose expire_at has passed, including the per-
-- subagent rows ADK writes beside them. SECURITY DEFINER so a scheduled job
-- can run it; db/hardening.sql revokes it from every API role.
CREATE OR REPLACE FUNCTION melchizedek_prune_sessions()
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE n BIGINT := 0;
BEGIN
  DELETE FROM adk_sessions WHERE expire_at IS NOT NULL AND expire_at < now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- Nightly when pg_cron is available (Supabase: Database → Extensions →
-- pg_cron). Without it, run `npm run sessions:prune` on a schedule.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('melchizedek-prune-sessions', '23 3 * * *',
                          'SELECT melchizedek_prune_sessions()');
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron schedule skipped: %', SQLERRM;
END
$cron$;

-- ── 5. Schema version ────────────────────────────────────────────────────────
-- One row per applied migration, so tooling (and the server) can tell a
-- current database from a stale one. Every migration ends by inserting its
-- own number.
CREATE TABLE IF NOT EXISTS melchizedek_schema_version (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO melchizedek_schema_version (version, name)
VALUES (1, '0001_base')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0002_erase_scope" source="db/migrations/0002_erase_scope.sql" -->
## Migration 0002_erase_scope

```sql
-- ============================================================================
-- 0002_erase_scope — one erase operation across every store (ADR 0020 item 7)
-- ============================================================================
-- melchizedek_erase_scope(scope_key, namespace, include_nested) deletes
-- everything that holds a scope's words, in one transaction, and returns a
-- row count per store:
--
--   memory_facts   adk_memory_facts   user_key = '<namespace>/<scope_key>'
--   sessions       adk_sessions       the scope's conversations, INCLUDING the
--                                     per-subagent rows ADK writes beside them
--                                     ('<SubAgent>:<scope>:<context>')
--   turns          adk_turns          ledger rows for those conversations
--   spans          adk_telemetry      spans of those turns' traces
--   payloads       adk_payloads       captured prompts of those traces
--   verdicts       adk_verdicts       judgments of those traces
--   labels         adk_labels         human labels of those traces
--   tasks          adk_a2a_tasks      A2A tasks the scope owns in those conversations
--                                     (0003; the Postgres adapter's task store)
--
-- namespace NULL erases the scope in every namespace. include_nested also
-- erases scopes nested beneath this one ('<scope_key>/...'), which is how a
-- key-level silo is erased together with its end users under keyMode byok.
-- Ledger tables are optional (db/telemetry.sql); absent ones report 0.
--
-- Conversations are identified by context id. When the same scope reused one
-- context id with two namespaces, a namespace-scoped erase removes both
-- conversations: erasure errs toward deleting, never toward keeping.
--
-- SECURITY INVOKER: it can delete only what the calling role can. It is
-- revoked from PUBLIC here and again by db/hardening.sql, and granted to
-- service_role where that role exists (Supabase).
-- ============================================================================

CREATE OR REPLACE FUNCTION melchizedek_erase_scope(
  p_scope_key      text,
  p_namespace      text    DEFAULT NULL,
  p_include_nested boolean DEFAULT false
) RETURNS TABLE(store text, deleted bigint)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  -- LIKE pattern for scopes nested beneath this one, with the scope's own
  -- wildcard characters escaped.
  nested_like text := replace(replace(replace(p_scope_key, '\', '\\'), '%', '\%'), '_', '\_') || '/%';
  contexts    text[];
  traces      text[];
  n           bigint;
BEGIN
  IF p_scope_key IS NULL OR btrim(p_scope_key) = '' THEN
    RAISE EXCEPTION 'melchizedek_erase_scope: scope_key is required';
  END IF;

  -- The conversations (context ids) being erased. With a namespace, they are
  -- the namespace's own session rows; without one, every row of the scope.
  -- adk_sessions.id is '<app_name>:<user_id>:<context id>'.
  SELECT coalesce(array_agg(DISTINCT substr(s.id, length(s.app_name) + length(s.user_id) + 3)), '{}')
    INTO contexts
  FROM adk_sessions s
  WHERE (s.user_id = p_scope_key OR (p_include_nested AND s.user_id LIKE nested_like))
    AND (p_namespace IS NULL OR s.app_name = p_namespace);

  -- Ledger traces of those conversations, collected before anything is deleted.
  IF to_regclass('public.adk_turns') IS NOT NULL THEN
    EXECUTE $q$
      SELECT coalesce(array_agg(DISTINCT trace_id), '{}') FROM adk_turns
      WHERE (user_id = $1 OR ($2 AND user_id LIKE $3))
        AND ($4 IS NULL OR session_id = ANY($5))
    $q$ INTO traces USING p_scope_key, p_include_nested, nested_like, p_namespace, contexts;
  ELSE
    traces := '{}';
  END IF;

  -- Memory facts. user_key is '<namespace>/<scope>' and a namespace never
  -- contains '/', so the scope is exactly what follows the first slash.
  DELETE FROM adk_memory_facts f
  WHERE (p_namespace IS NULL OR split_part(f.user_key, '/', 1) = p_namespace)
    AND (substr(f.user_key, strpos(f.user_key, '/') + 1) = p_scope_key
         OR (p_include_nested AND substr(f.user_key, strpos(f.user_key, '/') + 1) LIKE nested_like));
  GET DIAGNOSTICS n = ROW_COUNT;
  store := 'memory_facts'; deleted := n; RETURN NEXT;

  -- Sessions: every row of the scope in those conversations, whatever app
  -- name ADK gave it (subagents run under their own agent name).
  DELETE FROM adk_sessions s
  WHERE (s.user_id = p_scope_key OR (p_include_nested AND s.user_id LIKE nested_like))
    AND substr(s.id, length(s.app_name) + length(s.user_id) + 3) = ANY(contexts);
  GET DIAGNOSTICS n = ROW_COUNT;
  store := 'sessions'; deleted := n; RETURN NEXT;

  -- The ledger, when installed.
  IF to_regclass('public.adk_turns') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM adk_turns
      WHERE (user_id = $1 OR ($2 AND user_id LIKE $3))
        AND ($4 IS NULL OR session_id = ANY($5))
    $q$ USING p_scope_key, p_include_nested, nested_like, p_namespace, contexts;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'turns'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_telemetry') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_telemetry WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'spans'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_payloads') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_payloads WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'payloads'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_verdicts') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_verdicts WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'verdicts'; deleted := n; RETURN NEXT;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'adk_labels' AND column_name = 'trace_id'
  ) THEN
    EXECUTE 'DELETE FROM adk_labels WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'labels'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_a2a_tasks') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM adk_a2a_tasks
      WHERE (owner = $1 OR ($2 AND owner LIKE $3))
        AND ($4 IS NULL OR context_id = ANY($5))
    $q$ USING p_scope_key, p_include_nested, nested_like, p_namespace, contexts;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'tasks'; deleted := n; RETURN NEXT;
END;
$$;

-- No API role may execute it (db/hardening.sql repeats this for every
-- melchizedek function); the server's role gets it back.
DO $$
BEGIN
  REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION melchizedek_erase_scope(text, text, boolean) TO service_role;
  END IF;
END $$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (2, '0002_erase_scope')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0003_postgres_storage" source="db/migrations/0003_postgres_storage.sql" -->
## Migration 0003_postgres_storage

```sql
-- ============================================================================
-- 0003_postgres_storage — tables the direct-Postgres adapter writes (ADR 0021)
-- ============================================================================
-- lib/storage/postgres/ uses these instead of the whole-row JSONB rewrite the
-- Supabase session service does. Both adapters share adk_sessions (one row per
-- conversation: state, timestamps, expiry); the Postgres adapter keeps the
-- events here, one row per event, so two turns appending to one conversation
-- both land instead of the later write erasing the earlier one.
-- ============================================================================

-- ── 1. Session events: append-only, one row per event ──────────────────────
CREATE TABLE IF NOT EXISTS adk_session_events (
  session_id TEXT    NOT NULL REFERENCES adk_sessions(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  ts         DOUBLE PRECISION,           -- the event's own timestamp (milliseconds: ADK's Date.now())
  event      JSONB   NOT NULL,
  PRIMARY KEY (session_id, seq)
);

-- ── 2. A2A tasks: durable, shared across instances, scoped to their owner ──
-- One row per task. tenant/owner come from the A2A ServerCallContext
-- (the SDK's own scoping rule), so one caller cannot read another's task by
-- id, and a task survives a restart or a poll that lands on another process.
CREATE TABLE IF NOT EXISTS adk_a2a_tasks (
  tenant     TEXT        NOT NULL DEFAULT '',
  owner      TEXT        NOT NULL,
  agent_id   TEXT        NOT NULL,
  id         TEXT        NOT NULL,
  context_id TEXT,
  state      INTEGER,                    -- TaskState enum value
  status_ts  TEXT,                       -- task.status.timestamp (ISO), the list order
  task       JSONB       NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expire_at  TIMESTAMPTZ,
  PRIMARY KEY (tenant, owner, agent_id, id)
);
CREATE INDEX IF NOT EXISTS adk_a2a_tasks_list_idx
  ON adk_a2a_tasks (tenant, owner, agent_id, status_ts DESC, id DESC);
CREATE INDEX IF NOT EXISTS adk_a2a_tasks_expire_idx ON adk_a2a_tasks (expire_at);

-- ── 3. Lock both down like every other table ───────────────────────────────
-- (db/hardening.sql repeats this; it must also hold for a database that is
-- never hardened, such as a private Postgres with no REST layer.)
ALTER TABLE adk_session_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE adk_a2a_tasks ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON adk_session_events, adk_a2a_tasks FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON adk_session_events, adk_a2a_tasks FROM authenticated;
  END IF;
END $$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (3, '0003_postgres_storage')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0004_usage" source="db/migrations/0004_usage.sql" -->
## Migration 0004_usage

```sql
-- ============================================================================
-- 0004_usage — per-day usage counters for budgets (ADR 0026)
-- ============================================================================
-- One row per (UTC day, subject). A subject is 'caller:<name>' or
-- 'scope:<SHA-256 prefix of the scope key>': no user identifier is stored.
-- The server adds each finished task's spend with melchizedek_usage_add, one
-- atomic upsert, so several instances share the same counts. Rows hold
-- numbers only: no user text, no credentials.
-- ============================================================================

CREATE TABLE IF NOT EXISTS melchizedek_usage (
  day             DATE        NOT NULL,
  subject         TEXT        NOT NULL,
  tasks           BIGINT      NOT NULL DEFAULT 0,
  llm_calls       BIGINT      NOT NULL DEFAULT 0,
  input_tokens    BIGINT      NOT NULL DEFAULT 0,
  output_tokens   BIGINT      NOT NULL DEFAULT 0,
  thinking_tokens BIGINT      NOT NULL DEFAULT 0,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (day, subject)
);

-- Adds to a subject's counters for one day and returns the new totals.
CREATE OR REPLACE FUNCTION melchizedek_usage_add(
  p_day      date,
  p_subject  text,
  p_tasks    bigint,
  p_calls    bigint,
  p_input    bigint,
  p_output   bigint,
  p_thinking bigint
) RETURNS TABLE(tasks bigint, llm_calls bigint, input_tokens bigint, output_tokens bigint, thinking_tokens bigint)
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  INSERT INTO melchizedek_usage AS u (day, subject, tasks, llm_calls, input_tokens, output_tokens, thinking_tokens)
  VALUES (p_day, p_subject, p_tasks, p_calls, p_input, p_output, p_thinking)
  ON CONFLICT (day, subject) DO UPDATE SET
    tasks           = u.tasks + EXCLUDED.tasks,
    llm_calls       = u.llm_calls + EXCLUDED.llm_calls,
    input_tokens    = u.input_tokens + EXCLUDED.input_tokens,
    output_tokens   = u.output_tokens + EXCLUDED.output_tokens,
    thinking_tokens = u.thinking_tokens + EXCLUDED.thinking_tokens,
    updated_at      = NOW()
  RETURNING u.tasks, u.llm_calls, u.input_tokens, u.output_tokens, u.thinking_tokens;
$$;

-- Old days are history, not budget: keep 90 days.
CREATE OR REPLACE FUNCTION melchizedek_prune_usage()
RETURNS BIGINT
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  WITH gone AS (DELETE FROM melchizedek_usage WHERE day < CURRENT_DATE - 90 RETURNING 1)
  SELECT count(*) FROM gone;
$$;

ALTER TABLE melchizedek_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON FUNCTION melchizedek_usage_add(date, text, bigint, bigint, bigint, bigint, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION melchizedek_prune_usage() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON melchizedek_usage FROM anon;
    REVOKE ALL ON FUNCTION melchizedek_usage_add(date, text, bigint, bigint, bigint, bigint, bigint) FROM anon;
    REVOKE ALL ON FUNCTION melchizedek_prune_usage() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON melchizedek_usage FROM authenticated;
    REVOKE ALL ON FUNCTION melchizedek_usage_add(date, text, bigint, bigint, bigint, bigint, bigint) FROM authenticated;
    REVOKE ALL ON FUNCTION melchizedek_prune_usage() FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION melchizedek_usage_add(date, text, bigint, bigint, bigint, bigint, bigint) TO service_role;
    GRANT EXECUTE ON FUNCTION melchizedek_prune_usage() TO service_role;
  END IF;
END $$;

-- Nightly with the session prune, when pg_cron is available.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('melchizedek-prune-usage', '29 3 * * *', 'SELECT melchizedek_prune_usage()');
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron schedule skipped: %', SQLERRM;
END
$cron$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (4, '0004_usage')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0005_agent_registry" source="db/migrations/0005_agent_registry.sql" -->
## Migration 0005_agent_registry

```sql
-- ============================================================================
-- 0005_agent_registry — the agent registry, versioned (ADR 0018 items 4, 7)
-- ============================================================================
-- `adk_agent_registry` keeps its shape and stays the read path: one row per
-- id, `yaml_content` is the ACTIVE definition, so every server and publishing
-- tool written against it keeps working. What changes is that no write to it
-- can lose history:
--
--   * `adk_agent_registry_versions` is append-only: every definition an id
--     has ever held, numbered per id, with its config hash, author, note and
--     publish time. Updates and deletes are refused.
--   * A trigger on `adk_agent_registry` records the version on EVERY write,
--     whoever makes it (melchizedek-registry, an older deploy script, a
--     dashboard edit). Writing a definition an id already held re-activates
--     that version instead of adding a duplicate, so a rollback is just
--     writing the old content back, and melchizedek_registry_activate does
--     exactly that.
--   * Deleting the active row retires the id; its versions stay.
--
-- The author and note come from the transaction settings
-- `melchizedek.registry_author` / `melchizedek.registry_note`, which
-- melchizedek_registry_publish sets; a direct write records the database
-- role instead. The table holds agent definitions only: prompts and tool
-- lists, no user data. Existing rows become version 1 of their id.
-- Idempotent; safe to re-run.
-- ============================================================================

CREATE TABLE IF NOT EXISTS adk_agent_registry (
  id           TEXT PRIMARY KEY,
  yaml_content JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE adk_agent_registry ADD COLUMN IF NOT EXISTS version      INTEGER;
ALTER TABLE adk_agent_registry ADD COLUMN IF NOT EXISTS config_hash  TEXT;
ALTER TABLE adk_agent_registry ADD COLUMN IF NOT EXISTS published_by TEXT;
ALTER TABLE adk_agent_registry ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS adk_agent_registry_versions (
  id           TEXT        NOT NULL,
  version      INTEGER     NOT NULL,
  yaml_content JSONB       NOT NULL,
  config_hash  TEXT        NOT NULL,
  published_by TEXT        NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  note         TEXT,
  PRIMARY KEY (id, version)
);
CREATE INDEX IF NOT EXISTS idx_adk_agent_registry_versions_hash
  ON adk_agent_registry_versions (id, config_hash);

-- jsonb's text form is canonical (keys sorted, whitespace fixed), so equal
-- definitions hash equal whatever tool wrote them.
CREATE OR REPLACE FUNCTION melchizedek_registry_hash(p_config jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT encode(sha256(convert_to(p_config::text, 'UTF8')), 'hex');
$$;

-- ── Every write to the active table records a version ────────────────────
CREATE OR REPLACE FUNCTION melchizedek_registry_record()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  h        text := melchizedek_registry_hash(NEW.yaml_content);
  existing integer;
  author   text := COALESCE(NULLIF(current_setting('melchizedek.registry_author', true), ''), session_user::text);
  note     text := NULLIF(current_setting('melchizedek.registry_note', true), '');
BEGIN
  -- An update that does not change the definition is not a publish.
  IF TG_OP = 'UPDATE' AND OLD.config_hash = h AND OLD.version IS NOT NULL THEN
    NEW.version := OLD.version;
    NEW.config_hash := h;
    RETURN NEW;
  END IF;

  -- Serialise publishes of one id, so two writers cannot take one number.
  PERFORM pg_advisory_xact_lock(hashtext('melchizedek_registry:' || NEW.id));

  SELECT version INTO existing
  FROM adk_agent_registry_versions
  WHERE id = NEW.id AND config_hash = h
  ORDER BY version DESC
  LIMIT 1;

  IF existing IS NULL THEN
    SELECT COALESCE(MAX(version), 0) + 1 INTO existing
    FROM adk_agent_registry_versions WHERE id = NEW.id;
    INSERT INTO adk_agent_registry_versions (id, version, yaml_content, config_hash, published_by, note)
    VALUES (NEW.id, existing, NEW.yaml_content, h, author, note);
  END IF;

  NEW.version      := existing;
  NEW.config_hash  := h;
  NEW.published_by := author;
  NEW.published_at := NOW();
  NEW.updated_at   := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_adk_agent_registry_record ON adk_agent_registry;
CREATE TRIGGER trg_adk_agent_registry_record
  BEFORE INSERT OR UPDATE ON adk_agent_registry
  FOR EACH ROW EXECUTE FUNCTION melchizedek_registry_record();

-- ── History is append-only ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION melchizedek_registry_versions_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'adk_agent_registry_versions is append-only (% refused)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER IF EXISTS trg_adk_agent_registry_versions_immutable ON adk_agent_registry_versions;
CREATE TRIGGER trg_adk_agent_registry_versions_immutable
  BEFORE UPDATE OR DELETE ON adk_agent_registry_versions
  FOR EACH ROW EXECUTE FUNCTION melchizedek_registry_versions_immutable();

-- ── Publish and activate, with an author and a note ──────────────────────
-- Both return the version that is now active. Validation is the caller's:
-- the same schema the loader enforces (lib/registry.ts runs it first).
CREATE OR REPLACE FUNCTION melchizedek_registry_publish(
  p_id     text,
  p_config jsonb,
  p_author text,
  p_note   text DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v integer;
BEGIN
  IF p_id IS NULL OR p_id !~ '^[A-Za-z0-9_.-]{1,120}$' THEN
    RAISE EXCEPTION 'invalid registry id: %', p_id USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM set_config('melchizedek.registry_author', COALESCE(p_author, ''), true);
  PERFORM set_config('melchizedek.registry_note', COALESCE(p_note, ''), true);
  INSERT INTO adk_agent_registry (id, yaml_content) VALUES (p_id, p_config)
  ON CONFLICT (id) DO UPDATE SET yaml_content = EXCLUDED.yaml_content
  RETURNING version INTO v;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION melchizedek_registry_activate(
  p_id      text,
  p_version integer,
  p_author  text,
  p_note    text DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  cfg jsonb;
BEGIN
  SELECT yaml_content INTO cfg FROM adk_agent_registry_versions WHERE id = p_id AND version = p_version;
  IF cfg IS NULL THEN
    RAISE EXCEPTION 'no version % of registry id %', p_version, p_id USING ERRCODE = 'no_data_found';
  END IF;
  RETURN melchizedek_registry_publish(p_id, cfg, p_author, COALESCE(p_note, format('activate v%s', p_version)));
END;
$$;

-- ── Backfill: what is already live becomes version 1 ─────────────────────
-- The trigger does the recording; the update sets nothing that changes the
-- definition, so it only fires for rows that have no version yet.
DO $$
BEGIN
  PERFORM set_config('melchizedek.registry_author', 'migration 0005', true);
  PERFORM set_config('melchizedek.registry_note', 'the definition live when versioning began', true);
  UPDATE adk_agent_registry SET yaml_content = yaml_content WHERE version IS NULL;
END $$;

-- Locked down like every other table here; db/hardening.sql repeats it.
ALTER TABLE adk_agent_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE adk_agent_registry_versions ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON adk_agent_registry, adk_agent_registry_versions FROM anon, authenticated';
  END IF;
END $$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (5, '0005_agent_registry')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0006_task_leases" source="db/migrations/0006_task_leases.sql" -->
## Migration 0006_task_leases

```sql
-- ============================================================================
-- 0006_task_leases — a running A2A task belongs to a live instance (ADR 0021)
-- ============================================================================
-- An instance that saves a task while it is still running (submitted or
-- working) stamps it with its own id and a lease deadline, and renews the
-- lease while the task runs. A final state clears it. When an instance dies
-- mid-task its leases stop being renewed; any instance then finds the task
-- with an expired lease and marks it failed, instead of a client polling a
-- task that will never finish. A task waiting on its client (input-required)
-- holds no lease: nothing is running it.
-- Idempotent; safe to re-run.
-- ============================================================================

ALTER TABLE adk_a2a_tasks ADD COLUMN IF NOT EXISTS lease_owner TEXT;
ALTER TABLE adk_a2a_tasks ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;

-- Only leased rows are ever scanned for expiry.
CREATE INDEX IF NOT EXISTS adk_a2a_tasks_lease_idx
  ON adk_a2a_tasks (lease_until) WHERE lease_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS adk_a2a_tasks_lease_owner_idx
  ON adk_a2a_tasks (lease_owner) WHERE lease_owner IS NOT NULL;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (6, '0006_task_leases')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0007_memory_commit" source="db/migrations/0007_memory_commit.sql" -->
## Migration 0007_memory_commit

```sql
-- ============================================================================
-- 0007_memory_commit — memory ingestion commits as one unit (ADR 0020)
-- ============================================================================
-- Three parts of the memory contract that need the database:
--
--   * melchizedek_memory_ingest — the processed marker, durable: how many
--     events of each session have been distilled. It survives a restart, so
--     a turn is never extracted twice, and it advances in the SAME
--     transaction that stores the facts, so it can never run ahead of them
--     (ADR 0020 item 6). It holds identifiers only (scope and session id),
--     never the user's words; stale rows are pruned after 30 days.
--   * melchizedek_memory_commit — inserts a batch of facts, retires the rows
--     they supersede (linked to their replacement) and advances the marker,
--     in one transaction. Both storage backends call it; over the Supabase
--     REST API it is the only way to make those writes atomic.
--   * melchizedek_memory_dimensions — the size of the embedding column, so
--     the server can refuse an embedder whose vectors would not fit
--     (ADR 0020 item 5) instead of failing on every insert.
-- Idempotent; safe to re-run.
-- ============================================================================

CREATE TABLE IF NOT EXISTS melchizedek_memory_ingest (
  user_key        TEXT        NOT NULL,
  session_id      TEXT        NOT NULL,
  events_ingested INTEGER     NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_key, session_id)
);
CREATE INDEX IF NOT EXISTS idx_melchizedek_memory_ingest_updated ON melchizedek_memory_ingest (updated_at);

-- p_rows:   [{fact, embedding: [..], tag, fact_date, source, status, keys: [..]}]
-- p_retire: [{id, by_fact}] — retire row `id`, superseded by the new row whose
--           fact is `by_fact` (skipped if that fact was not inserted).
-- Returns the inserted rows. The marker only ever moves forward.
CREATE OR REPLACE FUNCTION melchizedek_memory_commit(
  p_user_key   text,
  p_session_id text,
  p_events     integer,
  p_rows       jsonb,
  p_retire     jsonb
) RETURNS TABLE(new_id uuid, new_fact text)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  inserted jsonb;
BEGIN
  IF p_user_key IS NULL OR btrim(p_user_key) = '' THEN
    RAISE EXCEPTION 'melchizedek_memory_commit: user_key is required';
  END IF;

  WITH ins AS (
    INSERT INTO adk_memory_facts (user_key, fact, embedding, tag, fact_date, source, status, keys)
    SELECT p_user_key,
           r->>'fact',
           (r->'embedding')::text::vector,
           r->>'tag',
           NULLIF(r->>'fact_date', '')::date,
           r->>'source',
           COALESCE(r->>'status', 'active'),
           COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(r->'keys', '[]'::jsonb))), '{}')
    FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) AS r
    RETURNING adk_memory_facts.id AS fid, adk_memory_facts.fact AS ffact
  )
  SELECT COALESCE(jsonb_object_agg(ffact, fid), '{}'::jsonb) INTO inserted FROM ins;

  UPDATE adk_memory_facts f
     SET status = 'superseded',
         superseded_by = (inserted->>(x->>'by_fact'))::uuid,
         updated_at = NOW()
    FROM jsonb_array_elements(COALESCE(p_retire, '[]'::jsonb)) AS x
   WHERE f.id = (x->>'id')::uuid
     AND f.user_key = p_user_key
     AND f.status = 'active'
     AND inserted ? (x->>'by_fact');

  IF p_session_id IS NOT NULL AND p_events IS NOT NULL THEN
    INSERT INTO melchizedek_memory_ingest AS m (user_key, session_id, events_ingested, updated_at)
    VALUES (p_user_key, p_session_id, p_events, NOW())
    ON CONFLICT (user_key, session_id) DO UPDATE
      SET events_ingested = GREATEST(m.events_ingested, EXCLUDED.events_ingested),
          updated_at = NOW();
  END IF;

  RETURN QUERY SELECT (e.value #>> '{}')::uuid, e.key FROM jsonb_each(inserted) AS e;
END;
$$;

CREATE OR REPLACE FUNCTION melchizedek_memory_dimensions()
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT NULLIF(a.atttypmod, -1)
  FROM pg_attribute a
  WHERE a.attrelid = to_regclass('public.adk_memory_facts')
    AND a.attname = 'embedding'
    AND NOT a.attisdropped;
$$;

CREATE OR REPLACE FUNCTION melchizedek_prune_memory_ingest()
RETURNS bigint
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  WITH d AS (DELETE FROM melchizedek_memory_ingest WHERE updated_at < NOW() - INTERVAL '30 days' RETURNING 1)
  SELECT count(*) FROM d;
$$;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('melchizedek-prune-memory-ingest', '37 3 * * *',
                          'SELECT melchizedek_prune_memory_ingest()');
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron schedule skipped: %', SQLERRM;
END
$cron$;

ALTER TABLE melchizedek_memory_ingest ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON melchizedek_memory_ingest FROM anon, authenticated';
  END IF;
END $$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (7, '0007_memory_commit')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0008_memory_retention" source="db/migrations/0008_memory_retention.sql" -->
## Migration 0008_memory_retention

```sql
-- ============================================================================
-- 0008_memory_retention — facts may expire per namespace (ADR 0020 item 7)
-- ============================================================================
-- A syndicate that declares `memory_retention_days` (with its own
-- `memory_namespace`) has facts older than that deleted. The server calls
-- this once when it loads the syndicate and daily after; the window lives in
-- the YAML, so removing it stops the pruning. A namespace is the part of
-- user_key before the first '/', and never contains one.
-- Idempotent; safe to re-run.
-- ============================================================================

CREATE OR REPLACE FUNCTION melchizedek_prune_memory(p_namespace text, p_days integer)
RETURNS bigint
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  n bigint;
BEGIN
  IF p_namespace IS NULL OR p_namespace !~ '^[A-Za-z0-9._-]{1,96}$' THEN
    RAISE EXCEPTION 'melchizedek_prune_memory: invalid namespace %', p_namespace USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_days IS NULL OR p_days < 1 THEN
    RAISE EXCEPTION 'melchizedek_prune_memory: days must be at least 1' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  DELETE FROM adk_memory_facts
   WHERE split_part(user_key, '/', 1) = p_namespace
     AND created_at < NOW() - make_interval(days => p_days);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (8, '0008_memory_retention')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0009_task_queue" source="db/migrations/0009_task_queue.sql" -->
## Migration 0009_task_queue

```sql
-- ============================================================================
-- 0009_task_queue — the task tools' list and job queue on Postgres (ADR 0021)
-- ============================================================================
-- The task tools (lib/tools/taskTools.ts) keep a user's small tasks and a
-- queue of background jobs. On Postgres each caller has its own list (owner
-- = the caller the tool call carries, the A2A server's scope key), and any
-- number of workers take jobs with FOR UPDATE SKIP LOCKED: a job is claimed
-- once, leased to its worker and renewed while it runs; a job whose worker
-- died is queued again, or failed after its attempts run out.
--
-- `record` is the whole task as the tools see it; kind and status are
-- repeated as columns for the queue's index. Ids are per owner (t1, t2…),
-- numbered from melchizedek_task_owners, whose row a change locks first.
-- Idempotent; safe to re-run.
-- ============================================================================

CREATE TABLE IF NOT EXISTS melchizedek_task_owners (
  owner   TEXT    PRIMARY KEY,
  next_id INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS melchizedek_tasks (
  owner       TEXT        NOT NULL,
  id          TEXT        NOT NULL,
  seq         INTEGER     NOT NULL,
  kind        TEXT        NOT NULL,
  status      TEXT        NOT NULL,
  record      JSONB       NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_owner TEXT,
  lease_until TIMESTAMPTZ,
  PRIMARY KEY (owner, id)
);
-- The queue: oldest queued background job first.
CREATE INDEX IF NOT EXISTS idx_melchizedek_tasks_queued
  ON melchizedek_tasks (seq) WHERE kind = 'background' AND status = 'queued';
CREATE INDEX IF NOT EXISTS idx_melchizedek_tasks_lease
  ON melchizedek_tasks (lease_until) WHERE lease_until IS NOT NULL;

ALTER TABLE melchizedek_task_owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE melchizedek_tasks ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON melchizedek_task_owners, melchizedek_tasks FROM anon, authenticated';
  END IF;
END $$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (9, '0009_task_queue')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0010_erase_complete" source="db/migrations/0010_erase_complete.sql" -->
## Migration 0010_erase_complete

```sql
-- ============================================================================
-- 0010_erase_complete.sql — erase reaches the stores added after 0002
-- ============================================================================
-- melchizedek_erase_scope (0002) predates the memory ingestion markers (0007)
-- and the task tools' tables (0009), so `DELETE /memory` left both behind:
-- the markers carry the scope's key and conversation ids, the task list is
-- the caller's own notes and jobs. This replaces the function with one that
-- erases them too, and reports them as `memory_markers` and `task_tools`.
-- A namespace erase keeps the task list: it belongs to the caller, not to a
-- syndicate. Idempotent.
-- ============================================================================

CREATE OR REPLACE FUNCTION melchizedek_erase_scope(
  p_scope_key      text,
  p_namespace      text    DEFAULT NULL,
  p_include_nested boolean DEFAULT false
) RETURNS TABLE(store text, deleted bigint)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  -- LIKE pattern for scopes nested beneath this one, with the scope's own
  -- wildcard characters escaped.
  nested_like text := replace(replace(replace(p_scope_key, '\', '\\'), '%', '\%'), '_', '\_') || '/%';
  contexts    text[];
  traces      text[];
  n           bigint;
BEGIN
  IF p_scope_key IS NULL OR btrim(p_scope_key) = '' THEN
    RAISE EXCEPTION 'melchizedek_erase_scope: scope_key is required';
  END IF;

  -- The conversations (context ids) being erased. With a namespace, they are
  -- the namespace's own session rows; without one, every row of the scope.
  -- adk_sessions.id is '<app_name>:<user_id>:<context id>'.
  SELECT coalesce(array_agg(DISTINCT substr(s.id, length(s.app_name) + length(s.user_id) + 3)), '{}')
    INTO contexts
  FROM adk_sessions s
  WHERE (s.user_id = p_scope_key OR (p_include_nested AND s.user_id LIKE nested_like))
    AND (p_namespace IS NULL OR s.app_name = p_namespace);

  -- Ledger traces of those conversations, collected before anything is deleted.
  IF to_regclass('public.adk_turns') IS NOT NULL THEN
    EXECUTE $q$
      SELECT coalesce(array_agg(DISTINCT trace_id), '{}') FROM adk_turns
      WHERE (user_id = $1 OR ($2 AND user_id LIKE $3))
        AND ($4 IS NULL OR session_id = ANY($5))
    $q$ INTO traces USING p_scope_key, p_include_nested, nested_like, p_namespace, contexts;
  ELSE
    traces := '{}';
  END IF;

  -- Memory facts. user_key is '<namespace>/<scope>' and a namespace never
  -- contains '/', so the scope is exactly what follows the first slash.
  DELETE FROM adk_memory_facts f
  WHERE (p_namespace IS NULL OR split_part(f.user_key, '/', 1) = p_namespace)
    AND (substr(f.user_key, strpos(f.user_key, '/') + 1) = p_scope_key
         OR (p_include_nested AND substr(f.user_key, strpos(f.user_key, '/') + 1) LIKE nested_like));
  GET DIAGNOSTICS n = ROW_COUNT;
  store := 'memory_facts'; deleted := n; RETURN NEXT;

  -- Sessions: every row of the scope in those conversations, whatever app
  -- name ADK gave it (subagents run under their own agent name).
  DELETE FROM adk_sessions s
  WHERE (s.user_id = p_scope_key OR (p_include_nested AND s.user_id LIKE nested_like))
    AND substr(s.id, length(s.app_name) + length(s.user_id) + 3) = ANY(contexts);
  GET DIAGNOSTICS n = ROW_COUNT;
  store := 'sessions'; deleted := n; RETURN NEXT;

  -- The ledger, when installed.
  IF to_regclass('public.adk_turns') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM adk_turns
      WHERE (user_id = $1 OR ($2 AND user_id LIKE $3))
        AND ($4 IS NULL OR session_id = ANY($5))
    $q$ USING p_scope_key, p_include_nested, nested_like, p_namespace, contexts;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'turns'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_telemetry') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_telemetry WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'spans'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_payloads') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_payloads WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'payloads'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_verdicts') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_verdicts WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'verdicts'; deleted := n; RETURN NEXT;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'adk_labels' AND column_name = 'trace_id'
  ) THEN
    EXECUTE 'DELETE FROM adk_labels WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'labels'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_a2a_tasks') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM adk_a2a_tasks
      WHERE (owner = $1 OR ($2 AND owner LIKE $3))
        AND ($4 IS NULL OR context_id = ANY($5))
    $q$ USING p_scope_key, p_include_nested, nested_like, p_namespace, contexts;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'tasks'; deleted := n; RETURN NEXT;

  -- Memory ingestion markers (migration 0007): how far each conversation was
  -- distilled. They carry the scope's key and its conversation ids.
  IF to_regclass('public.melchizedek_memory_ingest') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM melchizedek_memory_ingest m
      WHERE ($1 IS NULL OR split_part(m.user_key, '/', 1) = $1)
        AND (substr(m.user_key, strpos(m.user_key, '/') + 1) = $2
             OR ($3 AND substr(m.user_key, strpos(m.user_key, '/') + 1) LIKE $4))
    $q$ USING p_namespace, p_scope_key, p_include_nested, nested_like;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'memory_markers'; deleted := n; RETURN NEXT;

  -- The task tools' list and job queue (migration 0009), per caller across
  -- every syndicate: erased with the whole scope, kept by a namespace erase.
  n := 0;
  IF p_namespace IS NULL AND to_regclass('public.melchizedek_tasks') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM melchizedek_tasks WHERE owner = $1 OR ($2 AND owner LIKE $3)
    $q$ USING p_scope_key, p_include_nested, nested_like;
    GET DIAGNOSTICS n = ROW_COUNT;
    EXECUTE $q$
      DELETE FROM melchizedek_task_owners WHERE owner = $1 OR ($2 AND owner LIKE $3)
    $q$ USING p_scope_key, p_include_nested, nested_like;
  END IF;
  store := 'task_tools'; deleted := n; RETURN NEXT;
END;
$$;

-- No API role may execute it (db/hardening.sql repeats this for every
-- melchizedek function); the server's role gets it back.
DO $$
BEGIN
  REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION melchizedek_erase_scope(text, text, boolean) TO service_role;
  END IF;
END $$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (10, '0010_erase_complete')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0011_erase_expired" source="db/migrations/0011_erase_expired.sql" -->
## Migration 0011_erase_expired

```sql
-- ============================================================================
-- 0011_erase_expired.sql — a namespace erase reaches expired conversations
-- ============================================================================
-- melchizedek_erase_scope (0010) found a namespace's conversations through
-- its live adk_sessions rows and erased ledger turns and A2A tasks only for
-- those. Sessions expire after seven idle days (0001) while the ledger keeps
-- turns indefinitely, so a namespace erase (the default for DELETE /memory)
-- left every expired conversation's input, output and tool results behind
-- and reported success.
--
-- Turns and tasks do not record the memory namespace, so a namespace erase
-- now keeps only what provably belongs to ANOTHER namespace: rows whose
-- conversation is still live there. Everything else of the scope goes,
-- including conversations whose sessions have expired, whichever namespace
-- they were in. Erasure errs toward deleting, never toward keeping (0002).
-- An erase without a namespace is unchanged. Idempotent.
-- ============================================================================

CREATE OR REPLACE FUNCTION melchizedek_erase_scope(
  p_scope_key      text,
  p_namespace      text    DEFAULT NULL,
  p_include_nested boolean DEFAULT false
) RETURNS TABLE(store text, deleted bigint)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  -- LIKE pattern for scopes nested beneath this one, with the scope's own
  -- wildcard characters escaped.
  nested_like text := replace(replace(replace(p_scope_key, '\', '\\'), '%', '\%'), '_', '\_') || '/%';
  contexts    text[];
  kept        text[];
  traces      text[];
  n           bigint;
BEGIN
  IF p_scope_key IS NULL OR btrim(p_scope_key) = '' THEN
    RAISE EXCEPTION 'melchizedek_erase_scope: scope_key is required';
  END IF;

  -- The conversations (context ids) being erased. With a namespace, they are
  -- the namespace's own session rows; without one, every row of the scope.
  -- adk_sessions.id is '<app_name>:<user_id>:<context id>'.
  SELECT coalesce(array_agg(DISTINCT substr(s.id, length(s.app_name) + length(s.user_id) + 3)), '{}')
    INTO contexts
  FROM adk_sessions s
  WHERE (s.user_id = p_scope_key OR (p_include_nested AND s.user_id LIKE nested_like))
    AND (p_namespace IS NULL OR s.app_name = p_namespace);

  -- With a namespace: the conversations still live in another namespace,
  -- which are the only ones a namespace erase keeps. Sub-agent rows share
  -- their conversation's id, so excluding `contexts` keeps them with it.
  SELECT coalesce(array_agg(DISTINCT substr(s.id, length(s.app_name) + length(s.user_id) + 3)), '{}')
    INTO kept
  FROM adk_sessions s
  WHERE p_namespace IS NOT NULL
    AND (s.user_id = p_scope_key OR (p_include_nested AND s.user_id LIKE nested_like))
    AND s.app_name <> p_namespace
    AND NOT (substr(s.id, length(s.app_name) + length(s.user_id) + 3) = ANY(contexts));

  -- Ledger traces of the turns being erased, collected before anything is deleted.
  IF to_regclass('public.adk_turns') IS NOT NULL THEN
    EXECUTE $q$
      SELECT coalesce(array_agg(DISTINCT trace_id), '{}') FROM adk_turns
      WHERE (user_id = $1 OR ($2 AND user_id LIKE $3))
        AND ($4 IS NULL OR session_id IS NULL OR NOT (session_id = ANY($5)))
    $q$ INTO traces USING p_scope_key, p_include_nested, nested_like, p_namespace, kept;
  ELSE
    traces := '{}';
  END IF;

  -- Memory facts. user_key is '<namespace>/<scope>' and a namespace never
  -- contains '/', so the scope is exactly what follows the first slash.
  DELETE FROM adk_memory_facts f
  WHERE (p_namespace IS NULL OR split_part(f.user_key, '/', 1) = p_namespace)
    AND (substr(f.user_key, strpos(f.user_key, '/') + 1) = p_scope_key
         OR (p_include_nested AND substr(f.user_key, strpos(f.user_key, '/') + 1) LIKE nested_like));
  GET DIAGNOSTICS n = ROW_COUNT;
  store := 'memory_facts'; deleted := n; RETURN NEXT;

  -- Sessions: every row of the scope in those conversations, whatever app
  -- name ADK gave it (subagents run under their own agent name).
  DELETE FROM adk_sessions s
  WHERE (s.user_id = p_scope_key OR (p_include_nested AND s.user_id LIKE nested_like))
    AND substr(s.id, length(s.app_name) + length(s.user_id) + 3) = ANY(contexts);
  GET DIAGNOSTICS n = ROW_COUNT;
  store := 'sessions'; deleted := n; RETURN NEXT;

  -- The ledger, when installed.
  IF to_regclass('public.adk_turns') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM adk_turns
      WHERE (user_id = $1 OR ($2 AND user_id LIKE $3))
        AND ($4 IS NULL OR session_id IS NULL OR NOT (session_id = ANY($5)))
    $q$ USING p_scope_key, p_include_nested, nested_like, p_namespace, kept;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'turns'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_telemetry') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_telemetry WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'spans'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_payloads') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_payloads WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'payloads'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_verdicts') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_verdicts WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'verdicts'; deleted := n; RETURN NEXT;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'adk_labels' AND column_name = 'trace_id'
  ) THEN
    EXECUTE 'DELETE FROM adk_labels WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'labels'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_a2a_tasks') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM adk_a2a_tasks
      WHERE (owner = $1 OR ($2 AND owner LIKE $3))
        AND ($4 IS NULL OR context_id IS NULL OR NOT (context_id = ANY($5)))
    $q$ USING p_scope_key, p_include_nested, nested_like, p_namespace, kept;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'tasks'; deleted := n; RETURN NEXT;

  -- Memory ingestion markers (migration 0007): how far each conversation was
  -- distilled. They carry the scope's key and its conversation ids.
  IF to_regclass('public.melchizedek_memory_ingest') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM melchizedek_memory_ingest m
      WHERE ($1 IS NULL OR split_part(m.user_key, '/', 1) = $1)
        AND (substr(m.user_key, strpos(m.user_key, '/') + 1) = $2
             OR ($3 AND substr(m.user_key, strpos(m.user_key, '/') + 1) LIKE $4))
    $q$ USING p_namespace, p_scope_key, p_include_nested, nested_like;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'memory_markers'; deleted := n; RETURN NEXT;

  -- The task tools' list and job queue (migration 0009), per caller across
  -- every syndicate: erased with the whole scope, kept by a namespace erase.
  n := 0;
  IF p_namespace IS NULL AND to_regclass('public.melchizedek_tasks') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM melchizedek_tasks WHERE owner = $1 OR ($2 AND owner LIKE $3)
    $q$ USING p_scope_key, p_include_nested, nested_like;
    GET DIAGNOSTICS n = ROW_COUNT;
    EXECUTE $q$
      DELETE FROM melchizedek_task_owners WHERE owner = $1 OR ($2 AND owner LIKE $3)
    $q$ USING p_scope_key, p_include_nested, nested_like;
  END IF;
  store := 'task_tools'; deleted := n; RETURN NEXT;
END;
$$;

-- No API role may execute it (db/hardening.sql repeats this for every
-- melchizedek function); the server's role gets it back.
DO $$
BEGIN
  REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION melchizedek_erase_scope(text, text, boolean) TO service_role;
  END IF;
END $$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (11, '0011_erase_expired')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0012_audit_log" source="db/migrations/0012_audit_log.sql" -->
## Migration 0012_audit_log

```sql
-- ============================================================================
-- 0012_audit_log.sql — an append-only record of who did what, when (ADR 0042)
-- ============================================================================
-- One row per security-relevant event: a failed authentication, a task's
-- outcome, an erasure. The ledger (adk_turns) records what a turn said;
-- this records who asked, how they authenticated, from where, and what
-- happened, which is what an auditor asks for.
--
-- What a row holds: the event, its outcome, the caller's name and auth
-- method, a SHA-256 prefix of the scope (never the scope key itself), the
-- source address, the agent and task ids, and a small detail object. No
-- conversation content, ever.
--
-- Append-only: a trigger refuses UPDATE and DELETE. Rows leave only
-- through melchizedek_prune_audit(days), which removes rows older than the
-- retention period (the source address is personal data; keep it no longer
-- than the evidence needs). TRUNCATE is revoked from every API role. A
-- database superuser can still alter the table; ship the rows to a log
-- store you do not administer when the evidence must survive that.
-- Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS melchizedek_audit (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  event       TEXT NOT NULL,          -- auth.failure | task.end | memory.erase
  outcome     TEXT,                   -- denied | completed | failed | rejected | canceled | input-required | ok
  caller      TEXT,                   -- the authenticated caller's name ('shared-secret', a caller token's name, 'jwt')
  scope_hash  TEXT,                   -- SHA-256 prefix of the scope key; joins rows without naming a user
  source_ip   TEXT,
  agent_id    TEXT,
  task_id     TEXT,
  detail      JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS melchizedek_audit_at_idx ON melchizedek_audit (at);
CREATE INDEX IF NOT EXISTS melchizedek_audit_event_idx ON melchizedek_audit (event, at);

CREATE OR REPLACE FUNCTION melchizedek_audit_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- The retention function sets this for its own transaction only.
  IF TG_OP = 'DELETE' AND coalesce(current_setting('melchizedek.audit_prune', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'melchizedek_audit is append-only (% refused); rows leave only through melchizedek_prune_audit', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS melchizedek_audit_append_only ON melchizedek_audit;
CREATE TRIGGER melchizedek_audit_append_only
  BEFORE UPDATE OR DELETE ON melchizedek_audit
  FOR EACH ROW EXECUTE FUNCTION melchizedek_audit_append_only();

-- Retention: delete rows older than p_days (at least 1). Returns the count.
-- SECURITY DEFINER: the API role holds SELECT and INSERT only, so pruning
-- runs with the owner's rights, through this function and nothing else.
CREATE OR REPLACE FUNCTION melchizedek_prune_audit(p_days integer)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE n bigint;
BEGIN
  IF p_days IS NULL OR p_days < 1 THEN
    RAISE EXCEPTION 'melchizedek_prune_audit: p_days must be at least 1';
  END IF;
  PERFORM set_config('melchizedek.audit_prune', 'on', true);
  DELETE FROM melchizedek_audit WHERE at < now() - make_interval(days => p_days);
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('melchizedek.audit_prune', '', true);
  RETURN n;
END;
$$;

DO $$
BEGIN
  REVOKE ALL ON melchizedek_audit FROM PUBLIC;
  REVOKE ALL ON FUNCTION melchizedek_prune_audit(integer) FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON melchizedek_audit FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON melchizedek_audit FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    -- The server appends and reads; nothing else, so no UPDATE, DELETE or TRUNCATE.
    GRANT SELECT, INSERT ON melchizedek_audit TO service_role;
    GRANT EXECUTE ON FUNCTION melchizedek_prune_audit(integer) TO service_role;
  END IF;
END $$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (12, '0012_audit_log')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0013_tool_credentials" source="db/migrations/0013_tool_credentials.sql" -->
## Migration 0013_tool_credentials

```sql
-- ============================================================================
-- 0013_tool_credentials.sql — third-party OAuth tokens held for tools (ADR 0072)
-- ============================================================================
-- A tool that acts for an end user against a third-party API (a calendar, a
-- repository host, a CRM) needs that user's delegated access, not the
-- server's own key. melchizedek_tool_credentials holds one token set per
-- app, end user and provider:
--
--   app_name   the app the run pins (the root syndicate's memory namespace)
--   user_id    the A2A server's scope key, as sessions and tasks store it
--   provider   the provider's name as the tool asks for it ('github')
--   scopes     what the user granted
--   access_token_enc, refresh_token_enc
--              ciphertext only, in the engine's envelope ('mzc1.<key id>.…',
--              AES-256-GCM by default, lib/tools/credentialCipher.ts). The
--              CHECK refuses anything else, so a plaintext token cannot be
--              written by mistake. The key never reaches the database.
--   key_id     which key sealed the row, so a wrong key fails closed by name
--   expires_at when the access token stops working (NULL: not stated)
--   version    bumped by every write; a refresh writes only over the version
--              it read, so two instances refreshing at once keep one result
--
-- The server's role reads and writes it; no API role can (RLS on, grants
-- revoked, as db/hardening.sql repeats). melchizedek_erase_scope is replaced
-- with the 0011 function plus a `credentials` store, so one erase of a user
-- also removes their tokens (ADR 0020 item 7). Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS melchizedek_tool_credentials (
  app_name          TEXT        NOT NULL,
  user_id           TEXT        NOT NULL,
  provider          TEXT        NOT NULL,
  scopes            TEXT[]      NOT NULL DEFAULT '{}',
  access_token_enc  TEXT        NOT NULL CHECK (access_token_enc ~ '^mzc1[.]'),
  refresh_token_enc TEXT                 CHECK (refresh_token_enc IS NULL OR refresh_token_enc ~ '^mzc1[.]'),
  key_id            TEXT        NOT NULL,
  expires_at        TIMESTAMPTZ,
  version           INTEGER     NOT NULL DEFAULT 1,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  refreshed_at      TIMESTAMPTZ,
  PRIMARY KEY (app_name, user_id, provider)
);
-- Erase finds a user's rows across apps.
CREATE INDEX IF NOT EXISTS idx_melchizedek_tool_credentials_user
  ON melchizedek_tool_credentials (user_id);

ALTER TABLE melchizedek_tool_credentials ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  REVOKE ALL ON melchizedek_tool_credentials FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON melchizedek_tool_credentials FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON melchizedek_tool_credentials FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON melchizedek_tool_credentials TO service_role;
  END IF;
END $$;

-- One erase covers the credentials too: the 0011 function, plus the
-- `credentials` store at the end.
CREATE OR REPLACE FUNCTION melchizedek_erase_scope(
  p_scope_key      text,
  p_namespace      text    DEFAULT NULL,
  p_include_nested boolean DEFAULT false
) RETURNS TABLE(store text, deleted bigint)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  -- LIKE pattern for scopes nested beneath this one, with the scope's own
  -- wildcard characters escaped.
  nested_like text := replace(replace(replace(p_scope_key, '\', '\\'), '%', '\%'), '_', '\_') || '/%';
  contexts    text[];
  kept        text[];
  traces      text[];
  n           bigint;
BEGIN
  IF p_scope_key IS NULL OR btrim(p_scope_key) = '' THEN
    RAISE EXCEPTION 'melchizedek_erase_scope: scope_key is required';
  END IF;

  -- The conversations (context ids) being erased. With a namespace, they are
  -- the namespace's own session rows; without one, every row of the scope.
  -- adk_sessions.id is '<app_name>:<user_id>:<context id>'.
  SELECT coalesce(array_agg(DISTINCT substr(s.id, length(s.app_name) + length(s.user_id) + 3)), '{}')
    INTO contexts
  FROM adk_sessions s
  WHERE (s.user_id = p_scope_key OR (p_include_nested AND s.user_id LIKE nested_like))
    AND (p_namespace IS NULL OR s.app_name = p_namespace);

  -- With a namespace: the conversations still live in another namespace,
  -- which are the only ones a namespace erase keeps. Sub-agent rows share
  -- their conversation's id, so excluding `contexts` keeps them with it.
  SELECT coalesce(array_agg(DISTINCT substr(s.id, length(s.app_name) + length(s.user_id) + 3)), '{}')
    INTO kept
  FROM adk_sessions s
  WHERE p_namespace IS NOT NULL
    AND (s.user_id = p_scope_key OR (p_include_nested AND s.user_id LIKE nested_like))
    AND s.app_name <> p_namespace
    AND NOT (substr(s.id, length(s.app_name) + length(s.user_id) + 3) = ANY(contexts));

  -- Ledger traces of the turns being erased, collected before anything is deleted.
  IF to_regclass('public.adk_turns') IS NOT NULL THEN
    EXECUTE $q$
      SELECT coalesce(array_agg(DISTINCT trace_id), '{}') FROM adk_turns
      WHERE (user_id = $1 OR ($2 AND user_id LIKE $3))
        AND ($4 IS NULL OR session_id IS NULL OR NOT (session_id = ANY($5)))
    $q$ INTO traces USING p_scope_key, p_include_nested, nested_like, p_namespace, kept;
  ELSE
    traces := '{}';
  END IF;

  -- Memory facts. user_key is '<namespace>/<scope>' and a namespace never
  -- contains '/', so the scope is exactly what follows the first slash.
  DELETE FROM adk_memory_facts f
  WHERE (p_namespace IS NULL OR split_part(f.user_key, '/', 1) = p_namespace)
    AND (substr(f.user_key, strpos(f.user_key, '/') + 1) = p_scope_key
         OR (p_include_nested AND substr(f.user_key, strpos(f.user_key, '/') + 1) LIKE nested_like));
  GET DIAGNOSTICS n = ROW_COUNT;
  store := 'memory_facts'; deleted := n; RETURN NEXT;

  -- Sessions: every row of the scope in those conversations, whatever app
  -- name ADK gave it (subagents run under their own agent name).
  DELETE FROM adk_sessions s
  WHERE (s.user_id = p_scope_key OR (p_include_nested AND s.user_id LIKE nested_like))
    AND substr(s.id, length(s.app_name) + length(s.user_id) + 3) = ANY(contexts);
  GET DIAGNOSTICS n = ROW_COUNT;
  store := 'sessions'; deleted := n; RETURN NEXT;

  -- The ledger, when installed.
  IF to_regclass('public.adk_turns') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM adk_turns
      WHERE (user_id = $1 OR ($2 AND user_id LIKE $3))
        AND ($4 IS NULL OR session_id IS NULL OR NOT (session_id = ANY($5)))
    $q$ USING p_scope_key, p_include_nested, nested_like, p_namespace, kept;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'turns'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_telemetry') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_telemetry WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'spans'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_payloads') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_payloads WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'payloads'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_verdicts') IS NOT NULL THEN
    EXECUTE 'DELETE FROM adk_verdicts WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'verdicts'; deleted := n; RETURN NEXT;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'adk_labels' AND column_name = 'trace_id'
  ) THEN
    EXECUTE 'DELETE FROM adk_labels WHERE trace_id = ANY($1)' USING traces;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'labels'; deleted := n; RETURN NEXT;

  IF to_regclass('public.adk_a2a_tasks') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM adk_a2a_tasks
      WHERE (owner = $1 OR ($2 AND owner LIKE $3))
        AND ($4 IS NULL OR context_id IS NULL OR NOT (context_id = ANY($5)))
    $q$ USING p_scope_key, p_include_nested, nested_like, p_namespace, kept;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'tasks'; deleted := n; RETURN NEXT;

  -- Memory ingestion markers (migration 0007): how far each conversation was
  -- distilled. They carry the scope's key and its conversation ids.
  IF to_regclass('public.melchizedek_memory_ingest') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM melchizedek_memory_ingest m
      WHERE ($1 IS NULL OR split_part(m.user_key, '/', 1) = $1)
        AND (substr(m.user_key, strpos(m.user_key, '/') + 1) = $2
             OR ($3 AND substr(m.user_key, strpos(m.user_key, '/') + 1) LIKE $4))
    $q$ USING p_namespace, p_scope_key, p_include_nested, nested_like;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'memory_markers'; deleted := n; RETURN NEXT;

  -- The task tools' list and job queue (migration 0009), per caller across
  -- every syndicate: erased with the whole scope, kept by a namespace erase.
  n := 0;
  IF p_namespace IS NULL AND to_regclass('public.melchizedek_tasks') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM melchizedek_tasks WHERE owner = $1 OR ($2 AND owner LIKE $3)
    $q$ USING p_scope_key, p_include_nested, nested_like;
    GET DIAGNOSTICS n = ROW_COUNT;
    EXECUTE $q$
      DELETE FROM melchizedek_task_owners WHERE owner = $1 OR ($2 AND owner LIKE $3)
    $q$ USING p_scope_key, p_include_nested, nested_like;
  END IF;
  store := 'task_tools'; deleted := n; RETURN NEXT;

  -- Third-party credentials held for the scope's tools (this migration).
  -- They are filed per app (the memory namespace the run pins), so a
  -- namespace erase removes that app's and keeps the others; an erase
  -- without one removes every app's.
  IF to_regclass('public.melchizedek_tool_credentials') IS NOT NULL THEN
    EXECUTE $q$
      DELETE FROM melchizedek_tool_credentials c
      WHERE ($1 IS NULL OR c.app_name = $1)
        AND (c.user_id = $2 OR ($3 AND c.user_id LIKE $4))
    $q$ USING p_namespace, p_scope_key, p_include_nested, nested_like;
    GET DIAGNOSTICS n = ROW_COUNT;
  ELSE
    n := 0;
  END IF;
  store := 'credentials'; deleted := n; RETURN NEXT;
END;
$$;

-- No API role may execute it (db/hardening.sql repeats this for every
-- melchizedek function); the server's role gets it back.
DO $$
BEGIN
  REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION melchizedek_erase_scope(text, text, boolean) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION melchizedek_erase_scope(text, text, boolean) TO service_role;
  END IF;
END $$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (13, '0013_tool_credentials')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0014_durable_runs" source="db/migrations/0014_durable_runs.sql" -->
## Migration 0014_durable_runs

```sql
-- ============================================================================
-- 0014_durable_runs — long runs survive a restart and stop when cancelled
--                     (ADR 0113, extends ADR 0015)
-- ============================================================================
-- Two additions, both nullable columns on tables earlier migrations create:
--
--   melchizedek_tasks.checkpoint, checkpoint_at  (table from 0009)
--     A background job's latest step checkpoint, written by the worker that
--     holds the job's lease while it runs. It is kept BESIDE `record`, never
--     inside it, so task_get and task_list never show it. It survives only
--     while the job is `running` or `queued`: a job re-queued after its
--     worker died keeps it, and the next claim resumes from it; any other
--     status (done, failed, cancelled) clears it, and a pruned or erased
--     record takes it along.
--
--   adk_a2a_tasks.cancel_requested_at  (table from 0003, leases from 0006)
--     A cancel that reaches an instance not running the A2A task is recorded
--     here; the running instance's lease heartbeat sees it and aborts the
--     run, so cancel works across replicas.
--
-- No new table, so RLS and grants are unchanged. Idempotent; safe to re-run.
-- ============================================================================

ALTER TABLE melchizedek_tasks ADD COLUMN IF NOT EXISTS checkpoint JSONB;
ALTER TABLE melchizedek_tasks ADD COLUMN IF NOT EXISTS checkpoint_at TIMESTAMPTZ;

ALTER TABLE adk_a2a_tasks ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (14, '0014_durable_runs')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0015_model_pricing" source="db/migrations/0015_model_pricing.sql" -->
## Migration 0015_model_pricing

```sql
-- ============================================================================
-- 0015_model_pricing — what a model call costs, so the ledger records dollars
--                      (ADR 0136)
-- ============================================================================
-- model_pricing: USD per million tokens, one row per model id as the YAML
-- declares it (`claude-opus-5`, `gemini-3.8-flash`, `grok-4.7`). A row whose
-- id ends in `/*` prices every id under that prefix (`ollama/*`: local
-- models cost nothing). `thinking_per_mtok` NULL means thinking bills at the
-- output rate, as every provider here bills it. `verified_at` NULL means
-- nobody has checked the row against the vendor's price list: spend built on
-- it is a steering estimate (the convention ymir_model_pricing set).
--
-- Seeded from melch-obs's pricing.toml (2026-10). The seed never overwrites a
-- row: an operator's own rates survive a re-run. A rate change ships as a
-- later migration that UPDATEs the row and its verified_at.
--
-- The cost functions below are what db/telemetry.sql's ledger trigger calls
-- to fill adk_turns.cost_usd and adk_telemetry.cost_usd at write time:
--   melchizedek_cost_usd(model, input, output, thinking)  one call's cost,
--       NULL for a model with no row
--   melchizedek_usage_cost(usage)  a turn's cost from its per-model usage
--       ({"<model>": {"input": n, "output": n, "thinking": n}}), NULL when
--       any model in it has no row: a partial sum would read as the total.
-- Ledger output_tokens exclude thinking (genaiMapping's usage meaning), so
-- thinking is priced on top of output.
--
-- Nothing secret, nothing personal; hardening.sql closes it to the API roles
-- like every other table. Idempotent; safe to re-run.
-- ============================================================================

CREATE TABLE IF NOT EXISTS model_pricing (
  model              TEXT PRIMARY KEY,
  input_per_mtok     NUMERIC NOT NULL CHECK (input_per_mtok >= 0),
  output_per_mtok    NUMERIC NOT NULL CHECK (output_per_mtok >= 0),
  thinking_per_mtok  NUMERIC CHECK (thinking_per_mtok >= 0),
  verified_at        TIMESTAMPTZ,
  source             TEXT,
  note               TEXT,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO model_pricing (model, input_per_mtok, output_per_mtok, verified_at, source, note) VALUES
  -- Anthropic first-party rates; pricing.toml dates the check to the month (2026-06).
  ('claude-fable-5-1',      10.00, 50.00, '2026-06-01', 'melch-obs/pricing.toml', 'Anthropic first-party, checked 2026-06'),
  ('claude-fable-5',        10.00, 50.00, '2026-06-01', 'melch-obs/pricing.toml', 'Anthropic first-party, checked 2026-06'),
  ('claude-opus-5',          5.00, 25.00, '2026-06-01', 'melch-obs/pricing.toml', 'Anthropic first-party, checked 2026-06'),
  ('claude-opus-4-8',        5.00, 25.00, '2026-06-01', 'melch-obs/pricing.toml', 'Anthropic first-party, checked 2026-06'),
  ('claude-opus-4-7',        5.00, 25.00, '2026-06-01', 'melch-obs/pricing.toml', 'Anthropic first-party, checked 2026-06'),
  ('claude-opus-4-6',        5.00, 25.00, '2026-06-01', 'melch-obs/pricing.toml', 'Anthropic first-party, checked 2026-06'),
  ('claude-sonnet-5',        2.00, 10.00, '2026-06-01', 'melch-obs/pricing.toml', 'Anthropic first-party, checked 2026-06'),
  ('claude-sonnet-4-6',      3.00, 15.00, '2026-06-01', 'melch-obs/pricing.toml', 'Anthropic first-party, checked 2026-06'),
  ('claude-haiku-4-5',       1.00,  5.00, '2026-06-01', 'melch-obs/pricing.toml', 'Anthropic first-party, checked 2026-06'),
  ('gemini-3.5-flash-lite',  0.30,  2.50, '2026-10-01', 'melch-obs/pricing.toml', 'Gemini API standard tier, checked 2026-10-01'),
  -- Carried over from ymir_model_pricing, never checked against a vendor list.
  ('gemini-3.1-flash-lite',  0.10,  0.40, NULL, 'melch-obs/pricing.toml', 'unverified estimate'),
  ('gemini-3.7-flash',       0.30,  2.50, NULL, 'melch-obs/pricing.toml', 'unverified estimate'),
  ('gemini-3.8-flash',       0.30,  2.50, NULL, 'melch-obs/pricing.toml', 'placeholder at 3.7''s rate, unverified'),
  ('grok-4.5',               3.00, 15.00, NULL, 'melch-obs/pricing.toml', 'unverified estimate'),
  ('grok-4.7',               3.00, 15.00, NULL, 'melch-obs/pricing.toml', 'unverified estimate'),
  -- A local model bills nothing; that needs no vendor list.
  ('ollama/*',               0,     0,    '2026-10-15', 'engine', 'local models: no provider charge')
ON CONFLICT (model) DO NOTHING;

-- The row that prices `model`: its own, else its prefix's `<prefix>/*`.
CREATE OR REPLACE FUNCTION melchizedek_cost_usd(model TEXT, input BIGINT, output BIGINT, thinking BIGINT)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT (coalesce(input, 0) * p.input_per_mtok
          + coalesce(output, 0) * p.output_per_mtok
          + coalesce(thinking, 0) * coalesce(p.thinking_per_mtok, p.output_per_mtok)) / 1000000
  FROM model_pricing p
  WHERE p.model = melchizedek_cost_usd.model
     OR (position('/' IN melchizedek_cost_usd.model) > 0
         AND p.model = split_part(melchizedek_cost_usd.model, '/', 1) || '/*')
  ORDER BY (p.model = melchizedek_cost_usd.model) DESC
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION melchizedek_usage_cost(usage JSONB)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN usage IS NULL OR jsonb_typeof(usage) <> 'object' THEN NULL
    -- bool_and over no rows is NULL: a turn that made no model call costs nothing.
    WHEN coalesce(bool_and(c.cost IS NOT NULL), true) THEN coalesce(sum(c.cost), 0)
    ELSE NULL
  END
  FROM (
    SELECT melchizedek_cost_usd(
             e.key,
             CASE WHEN jsonb_typeof(e.value->'input') = 'number' THEN (e.value->>'input')::numeric::bigint END,
             CASE WHEN jsonb_typeof(e.value->'output') = 'number' THEN (e.value->>'output')::numeric::bigint END,
             CASE WHEN jsonb_typeof(e.value->'thinking') = 'number' THEN (e.value->>'thinking')::numeric::bigint END
           ) AS cost
    FROM jsonb_each(CASE WHEN jsonb_typeof(usage) = 'object' THEN usage ELSE '{}'::jsonb END) e
  ) c
$$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (15, '0015_model_pricing')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0016_span_tree" source="db/migrations/0016_span_tree.sql" -->
## Migration 0016_span_tree

```sql
-- ============================================================================
-- 0016_span_tree — the ledger keeps a turn's span tree and its cache tokens
--                  (ADR 0139)
-- ============================================================================
-- adk_telemetry holds one row per span the ledger keeps: the turn's root,
-- each agent run, model step and provider call, tool call, script run and
-- call, workflow walk and node run (lib/observability/lineage.ts
-- ledgerSpanKind). Each row now says where it sits:
--   parent_span_id  the nearest ancestor span the ledger keeps a row for;
--                   NULL for a root, and for every row written before 0016
--   kind            turn | agent | model | tool | script | node; NULL for a
--                   row written before 0016
--   error           the span failed (an error status or code, a tool's error
--                   response); NULL for a row written before 0016
-- The full span (attributes, events, status) stays in `span`.
--
-- Cache tokens, the parts of input_tokens a provider read from or wrote to
-- its prompt cache (lib/models/contract.ts Usage), priced at their own rates
-- by 0017_cache_pricing:
--   adk_telemetry.cache_read_tokens / cache_write_tokens  one call's (an
--       llm.request row), or the turn's sum (a root row)
--   adk_turns.cache_read_tokens / cache_write_tokens      summed over every
--       call of the turn, as a provider bills them
-- NULL where nothing was reported, and on every row written before 0016.
--
-- The ledger tables are optional: db/telemetry.sql creates them, after the
-- migrations, and adds the same columns for a fresh install. This migration
-- upgrades a ledger that already exists in place, and does nothing where
-- there is none. Numbers and span ids only: nothing personal, nothing secret.
-- Idempotent; safe to re-run.
-- ============================================================================

DO $span_tree$
BEGIN
  IF to_regclass('public.adk_telemetry') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS parent_span_id     TEXT';
    EXECUTE 'ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS kind               TEXT';
    EXECUTE 'ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS error              BOOLEAN';
    EXECUTE 'ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS cache_read_tokens  INTEGER';
    EXECUTE 'ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS cache_write_tokens INTEGER';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_adk_telemetry_parent ON adk_telemetry (trace_id, parent_span_id)';
  END IF;
  IF to_regclass('public.adk_turns') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS cache_read_tokens  INTEGER';
    EXECUTE 'ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS cache_write_tokens INTEGER';
  END IF;
END
$span_tree$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (16, '0016_span_tree')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0017_cache_pricing" source="db/migrations/0017_cache_pricing.sql" -->
## Migration 0017_cache_pricing

```sql
-- ============================================================================
-- 0017_cache_pricing — prompt-cache reads and writes at their own rates
--                      (ADR 0139, extends ADR 0136)
-- ============================================================================
-- model_pricing gains two rates, USD per million tokens:
--   cache_read_per_mtok   a token read from the provider's prompt cache
--   cache_write_per_mtok  a token written to it (Anthropic's 5-minute cache,
--                         the TTL the engine's requests get; OpenAI's 30-minute
--                         write where its price list names one)
-- NULL prices that token as input, which is what every row meant before:
-- a cache token is an input token (lib/models/contract.ts Usage counts both
-- inside inputTokens), so a row without cache rates prices exactly as 0015.
--
-- The cost functions take the two counts:
--   melchizedek_cost_usd(model, input, output, thinking, cache_read, cache_write)
--       input less both cache counts at the input rate, each cache count at
--       its rate, output, thinking at the thinking rate (else output's)
--   melchizedek_cost_usd(model, input, output, thinking)  the same with no
--       cache tokens, kept for a caller written against 0015
--   melchizedek_usage_cost(usage)  reads each model's cache_read and
--       cache_write beside input, output and thinking in syndicate.usage;
--       melchizedek_usage_text_cost (db/telemetry.sql) calls it, so the
--       ledger trigger prices a turn's cache tokens too.
--
-- The seed: rates checked against the vendors' own price lists on
-- 2026-10-20 (platform.claude.com/docs/en/about-claude/pricing and
-- developers.openai.com/api/docs/pricing, standard tier), with verified_at
-- set to that day. An Anthropic row 0015 seeded gains its cache rates only
-- while it still holds 0015's input and output rates and no cache rate: an
-- operator's own rates are never overwritten. New rows never overwrite a
-- row that exists. Models the engine names but the lists price by prompt
-- length beyond a flat row (claude-haiku-5-5, gpt-5.5 and gpt-5.4 over
-- 272K) are left as noted below. Gemini, Grok and Kimi rows get no cache
-- rates here (none was checked): their cache tokens price as input.
--
-- Nothing secret, nothing personal. Idempotent; safe to re-run.
-- ============================================================================

ALTER TABLE model_pricing ADD COLUMN IF NOT EXISTS cache_read_per_mtok  NUMERIC CHECK (cache_read_per_mtok >= 0);
ALTER TABLE model_pricing ADD COLUMN IF NOT EXISTS cache_write_per_mtok NUMERIC CHECK (cache_write_per_mtok >= 0);

-- Anthropic: the rows 0015 seeded, at the rates it seeded them.
UPDATE model_pricing p
SET cache_read_per_mtok  = s.cache_read,
    cache_write_per_mtok = s.cache_write,
    verified_at = '2026-10-20',
    source = 'platform.claude.com/docs/en/about-claude/pricing',
    note = 'Anthropic first-party, checked 2026-10-20; cache write is the 5-minute rate',
    updated_at = now()
FROM (VALUES
  ('claude-fable-5-1',  10.00, 50.00, 0.25, 12.50),
  ('claude-fable-5',    10.00, 50.00, 1.00, 12.50),
  ('claude-opus-5',      5.00, 25.00, 0.50,  6.25),
  ('claude-opus-4-8',    5.00, 25.00, 0.50,  6.25),
  ('claude-opus-4-7',    5.00, 25.00, 0.50,  6.25),
  ('claude-opus-4-6',    5.00, 25.00, 0.50,  6.25),
  ('claude-sonnet-5',    2.00, 10.00, 0.20,  2.50),
  ('claude-sonnet-4-6',  3.00, 15.00, 0.30,  3.75),
  ('claude-haiku-4-5',   1.00,  5.00, 0.10,  1.25)
) AS s(model, input, output, cache_read, cache_write)
WHERE p.model = s.model
  AND p.input_per_mtok = s.input
  AND p.output_per_mtok = s.output
  AND p.cache_read_per_mtok IS NULL
  AND p.cache_write_per_mtok IS NULL;

INSERT INTO model_pricing (model, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, verified_at, source, note) VALUES
  -- Anthropic models 0015 did not seed. claude-haiku-5-5 is left out: its
  -- price doubles past a 100K-token prompt, which a flat row cannot say.
  ('claude-opus-5-5',    4.00, 20.00, 0.20, 5.00, '2026-10-20', 'platform.claude.com/docs/en/about-claude/pricing', 'Anthropic first-party, checked 2026-10-20; cache write is the 5-minute rate'),
  ('claude-sonnet-5-5',  2.00, 10.00, 0.10, 2.50, '2026-10-20', 'platform.claude.com/docs/en/about-claude/pricing', 'Anthropic first-party, checked 2026-10-20; cache write is the 5-minute rate'),
  -- OpenAI, standard tier. Reasoning tokens bill as output (thinking NULL).
  -- A NULL cache write: the list names no write rate, so a write prices as input.
  ('gpt-6-astra',       10.00, 50.00, 1.00,  12.50, '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20; cache write is the 30-minute rate'),
  ('gpt-6.1-sol',        2.00, 10.00, 0.10,  2.50,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20; cache write is the 30-minute rate'),
  ('gpt-6-sol',          2.00, 10.00, 0.20,  2.50,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20; cache write is the 30-minute rate'),
  ('gpt-6-luna',         0.10,  0.50, 0.01,  0.125, '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20; cache write is the 30-minute rate'),
  ('gpt-5.6-sol',        4.00, 20.00, 0.40,  5.00,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20; cache write is the 30-minute rate'),
  ('gpt-5.6-terra',      2.00, 12.00, 0.20,  2.50,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20; cache write is the 30-minute rate'),
  ('gpt-5.6-luna',       0.20,  1.20, 0.02,  0.25,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20; cache write is the 30-minute rate'),
  ('gpt-5.5',            5.00, 30.00, 0.50,  NULL,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20; the rate for prompts under 272K tokens'),
  ('gpt-5.4',            2.50, 15.00, 0.25,  NULL,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20; the rate for prompts under 272K tokens'),
  ('gpt-5.2',            1.75, 14.00, 0.175, NULL,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20'),
  ('gpt-5.1',            1.25, 10.00, 0.125, NULL,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20'),
  ('gpt-5',              1.25, 10.00, 0.125, NULL,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20'),
  ('gpt-5-mini',         0.25,  2.00, 0.025, NULL,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20'),
  ('gpt-5-nano',         0.05,  0.40, 0.005, NULL,  '2026-10-20', 'developers.openai.com/api/docs/pricing', 'OpenAI standard tier, checked 2026-10-20')
ON CONFLICT (model) DO NOTHING;

-- The row that prices `model`: its own, else its prefix's `<prefix>/*`.
CREATE OR REPLACE FUNCTION melchizedek_cost_usd(model TEXT, input BIGINT, output BIGINT, thinking BIGINT, cache_read BIGINT, cache_write BIGINT)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT (greatest(coalesce(input, 0) - coalesce(cache_read, 0) - coalesce(cache_write, 0), 0) * p.input_per_mtok
          + coalesce(cache_read, 0) * coalesce(p.cache_read_per_mtok, p.input_per_mtok)
          + coalesce(cache_write, 0) * coalesce(p.cache_write_per_mtok, p.input_per_mtok)
          + coalesce(output, 0) * p.output_per_mtok
          + coalesce(thinking, 0) * coalesce(p.thinking_per_mtok, p.output_per_mtok)) / 1000000
  FROM model_pricing p
  WHERE p.model = melchizedek_cost_usd.model
     OR (position('/' IN melchizedek_cost_usd.model) > 0
         AND p.model = split_part(melchizedek_cost_usd.model, '/', 1) || '/*')
  ORDER BY (p.model = melchizedek_cost_usd.model) DESC
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION melchizedek_cost_usd(model TEXT, input BIGINT, output BIGINT, thinking BIGINT)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT melchizedek_cost_usd(model, input, output, thinking, 0::bigint, 0::bigint)
$$;

CREATE OR REPLACE FUNCTION melchizedek_usage_cost(usage JSONB)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN usage IS NULL OR jsonb_typeof(usage) <> 'object' THEN NULL
    -- bool_and over no rows is NULL: a turn that made no model call costs nothing.
    WHEN coalesce(bool_and(c.cost IS NOT NULL), true) THEN coalesce(sum(c.cost), 0)
    ELSE NULL
  END
  FROM (
    SELECT melchizedek_cost_usd(
             e.key,
             CASE WHEN jsonb_typeof(e.value->'input') = 'number' THEN (e.value->>'input')::numeric::bigint END,
             CASE WHEN jsonb_typeof(e.value->'output') = 'number' THEN (e.value->>'output')::numeric::bigint END,
             CASE WHEN jsonb_typeof(e.value->'thinking') = 'number' THEN (e.value->>'thinking')::numeric::bigint END,
             CASE WHEN jsonb_typeof(e.value->'cache_read') = 'number' THEN (e.value->>'cache_read')::numeric::bigint END,
             CASE WHEN jsonb_typeof(e.value->'cache_write') = 'number' THEN (e.value->>'cache_write')::numeric::bigint END
           ) AS cost
    FROM jsonb_each(CASE WHEN jsonb_typeof(usage) = 'object' THEN usage ELSE '{}'::jsonb END) e
  ) c
$$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (17, '0017_cache_pricing')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0018_queue_view" source="db/migrations/0018_queue_view.sql" -->
## Migration 0018_queue_view

```sql
-- ============================================================================
-- 0018_queue_view — the job queue as an operator reads it (ADR 0021, 0113)
-- ============================================================================
-- A read model over melchizedek_tasks (migration 0009, checkpoint columns
-- from 0014): one row per background job, with what an operator asks of a
-- queue — is it stuck, how often was it tried, why did it fail. Todo items
-- are not jobs and are left out. Nothing is stored; the view reads the
-- table as it stands.
--
--   owner          the list the job belongs to (the caller's scope key;
--                  '' for a shared list)
--   id             the job's id within that list (t1, t2, …)
--   title          the job's title as queued (user text)
--   status         queued | running | done | failed | cancelled
--   attempts       claims so far (a claim counts one, a retry resets it)
--   retries        attempts beyond the first: GREATEST(attempts - 1, 0)
--   max_attempts   the claims a job gets before an interruption fails it
--                  (MAX_ATTEMPTS in lib/tools/taskTools.ts)
--   dead_lettered  true when the job failed and will not run again unless
--                  someone retries it (status 'failed')
--   last_error     the error the job failed with, or why it was not retried
--                  (cut at 1,000 characters when written)
--   lease_owner    the worker holding a running job, and lease_until when
--                  its claim runs out: a running job whose lease is past is
--                  stuck until the next recover()
--   has_checkpoint whether a resumable checkpoint is kept (running or
--                  queued only), and checkpoint_at when it was saved
--   created_at, started_at, finished_at, updated_at
--
-- Retry a dead-lettered or cancelled job with postgresStorage().retryTask
-- (owner, id), the same rule task_update's `queued` applies. The view has
-- the table's owner's privileges where security_invoker is not available
-- (Postgres < 15), so it is revoked from the API roles here and in
-- db/hardening.sql, like the table. Idempotent; safe to re-run.
-- ============================================================================

CREATE OR REPLACE VIEW melchizedek_task_queue AS
  SELECT
    t.owner,
    t.id,
    t.record->>'title'                                        AS title,
    t.status,
    COALESCE((t.record->>'attempts')::int, 0)                 AS attempts,
    GREATEST(COALESCE((t.record->>'attempts')::int, 0) - 1, 0) AS retries,
    2                                                         AS max_attempts,
    (t.status = 'failed')                                     AS dead_lettered,
    t.record->>'error'                                        AS last_error,
    t.lease_owner,
    t.lease_until,
    (t.checkpoint IS NOT NULL)                                AS has_checkpoint,
    t.checkpoint_at,
    (t.record->>'created_at')::timestamptz                    AS created_at,
    (t.record->>'started_at')::timestamptz                    AS started_at,
    (t.record->>'finished_at')::timestamptz                   AS finished_at,
    t.updated_at
  FROM melchizedek_tasks t
  WHERE t.kind = 'background';

COMMENT ON VIEW melchizedek_task_queue IS
  'Background jobs as an operator reads them: status, attempts, retries, dead_lettered, last_error, lease and checkpoint. Retry with postgresStorage().retryTask(owner, id). Migration 0018.';

-- Postgres 15+: the view reads with the querying role's rights.
DO $$
BEGIN
  IF current_setting('server_version_num')::int >= 150000 THEN
    EXECUTE 'ALTER VIEW melchizedek_task_queue SET (security_invoker = true)';
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON melchizedek_task_queue FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON melchizedek_task_queue FROM authenticated';
  END IF;
END $$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (18, '0018_queue_view')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0019_deepseek_kimi_pricing" source="db/migrations/0019_deepseek_kimi_pricing.sql" -->
## Migration 0019_deepseek_kimi_pricing

```sql
-- ============================================================================
-- 0019_deepseek_kimi_pricing — price rows for DeepSeek and Moonshot Kimi
--                              (extends ADR 0136 and ADR 0139)
-- ============================================================================
-- Rows only, in 0017's column layout (USD per million tokens):
--   input_per_mtok        an input token that is not a cache hit
--   output_per_mtok       an output token (thinking included: NULL thinking
--                         rate, so thinking prices at the output rate)
--   cache_read_per_mtok   an input token read from the provider's cache
--   cache_write_per_mtok  NULL: neither vendor bills a cache write, so a
--                         written token prices as input
--
-- DeepSeek (lib/models/deepseekAdapter.ts): the PEAK rates. DeepSeek bills
-- off-peak at half, and peak (01:00–04:00 and 06:00–10:00 UTC on weekdays)
-- at exactly double the off-peak list; a flat row cannot say the hour, so
-- it holds the higher rate and a budget never underestimates a call.
-- Off-peak per 1M: deepseek-flash $0.15 in / $0.003 cache hit / $0.60 out;
-- deepseek-v4-pro $0.66 / $0.022 / $1.98. Checked 2026-10-22 against
-- api-docs.deepseek.com/quick_start/pricing. The retired deepseek-v4-flash
-- and deepseek-v4-flash-vision-exp ids are still accepted, served by
-- V4.1-Flash and billed at Flash's price, so they get Flash's row.
--
-- Moonshot Kimi (lib/models/kimiAdapter.ts): no row until now. The rates
-- are the family table in the adapter's header (platform.moonshot.ai ›
-- Model list, October 2026); verified_at stays NULL because this migration
-- did not re-check them against the vendor's list (0015's convention: spend
-- built on the row is a steering estimate until someone does).
--
-- New rows never overwrite a row that exists: an operator's own rates
-- survive. Nothing secret, nothing personal. Idempotent; safe to re-run.
-- ============================================================================

INSERT INTO model_pricing (model, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, verified_at, source, note) VALUES
  -- DeepSeek, peak rates (double the off-peak list).
  ('deepseek-flash',               0.30, 1.20, 0.006, NULL, '2026-10-22', 'api-docs.deepseek.com/quick_start/pricing', 'DeepSeek first-party, checked 2026-10-22; PEAK rate (01:00-04:00 and 06:00-10:00 UTC weekdays), double the off-peak $0.15 / $0.003 / $0.60, held so budgets never underestimate'),
  ('deepseek-v4-pro',              1.32, 3.96, 0.044, NULL, '2026-10-22', 'api-docs.deepseek.com/quick_start/pricing', 'DeepSeek first-party, checked 2026-10-22; PEAK rate (01:00-04:00 and 06:00-10:00 UTC weekdays), double the off-peak $0.66 / $0.022 / $1.98, held so budgets never underestimate'),
  ('deepseek-v4-flash',            0.30, 1.20, 0.006, NULL, '2026-10-22', 'api-docs.deepseek.com/quick_start/pricing', 'DeepSeek first-party, checked 2026-10-22; retired id served by V4.1-Flash and billed at Flash price; PEAK rate, double the off-peak $0.15 / $0.003 / $0.60'),
  ('deepseek-v4-flash-vision-exp', 0.30, 1.20, 0.006, NULL, '2026-10-22', 'api-docs.deepseek.com/quick_start/pricing', 'DeepSeek first-party, checked 2026-10-22; retired id served by V4.1-Flash and billed at Flash price; PEAK rate, double the off-peak $0.15 / $0.003 / $0.60'),
  -- Moonshot Kimi, from the family table in lib/models/kimiAdapter.ts.
  ('kimi-k3',                      3.00, 15.00, 0.30, NULL, NULL, 'platform.moonshot.ai (Model list, October 2026), via the family table in lib/models/kimiAdapter.ts', 'Moonshot first-party; not re-checked by this migration'),
  ('kimi-k2.6',                    0.95,  4.00, 0.16, NULL, NULL, 'platform.moonshot.ai (Model list, October 2026), via the family table in lib/models/kimiAdapter.ts', 'Moonshot first-party; not re-checked by this migration'),
  ('kimi-k2.7-code',               0.95,  4.00, 0.19, NULL, NULL, 'platform.moonshot.ai (Model list, October 2026), via the family table in lib/models/kimiAdapter.ts', 'Moonshot first-party; not re-checked by this migration'),
  ('kimi-k2.7-code-highspeed',     1.90,  8.00, 0.38, NULL, NULL, 'platform.moonshot.ai (Model list, October 2026), via the family table in lib/models/kimiAdapter.ts', 'Moonshot first-party; not re-checked by this migration')
ON CONFLICT (model) DO NOTHING;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (19, '0019_deepseek_kimi_pricing')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0020_embedding_flash_grok_pricing" source="db/migrations/0020_embedding_flash_grok_pricing.sql" -->
## Migration 0020_embedding_flash_grok_pricing

```sql
-- ============================================================================
-- 0020_embedding_flash_grok_pricing — price rows for three models a ledger
--                                     already holds calls of (extends ADR 0136)
-- ============================================================================
-- Rows only, in 0017's column layout (USD per million tokens). A deployment's
-- ledger (penguin's, 2026-10-22) had calls of these three models priced NULL
-- because no row existed; scripts that re-price NULL rows can now fill them.
--
-- grok-4.3: xAI first-party, docs.x.ai/docs/models, checked 2026-10-22. The
-- row holds the rate under 200k prompt tokens ($1.25 in / $0.20 cached /
-- $2.50 out); a request of 200k or more is billed at double for all its
-- tokens ($2.50 / $0.40 / $5.00), which a flat row cannot say: such a call
-- is underestimated by half.
--
-- gemini-embedding-001: Google's GA announcement for the Gemini API
-- (developers.googleblog.com, "Gemini Embedding now generally available"):
-- $0.15 per 1M input tokens, no output tokens. Google's current pricing page
-- lists only its successor (gemini-embedding-2), so verified_at stays NULL.
--
-- gemini-3.5-flash: $1.50 in / $0.15 cached / $9.00 out, as two pricing
-- guides give it, one citing Google's Gemini API pricing documentation
-- (June 2026). Google's current page no longer lists the model (superseded
-- by 3.6 and 3.8 Flash), so this could not be checked against the vendor:
-- verified_at NULL, a steering estimate (0015's convention).
--
-- New rows never overwrite a row that exists: an operator's own rates
-- survive. Nothing secret, nothing personal. Idempotent; safe to re-run.
-- ============================================================================

INSERT INTO model_pricing (model, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, verified_at, source, note) VALUES
  ('grok-4.3',             1.25, 2.50, 0.20, NULL, '2026-10-22', 'docs.x.ai/docs/models', 'xAI first-party, checked 2026-10-22; rate under 200k prompt tokens (a request of 200k or more bills $2.50 / $0.40 / $5.00)'),
  ('gemini-embedding-001', 0.15, 0.00, NULL, NULL, NULL,         'developers.googleblog.com, Gemini Embedding now generally available in the Gemini API', 'Google first-party announcement; input only; no longer on the current pricing page (successor gemini-embedding-2), not re-checked'),
  ('gemini-3.5-flash',     1.50, 9.00, 0.15, NULL, NULL,         'eesel.ai Gemini 3 pricing guide (citing ai.google.dev pricing, June 2026), agreeing with other guides', 'unverified: off Google''s current pricing page (superseded by 3.6 and 3.8 Flash)')
ON CONFLICT (model) DO NOTHING;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (20, '0020_embedding_flash_grok_pricing')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0021_correct_gemini_flash_grok_rates" source="db/migrations/0021_correct_gemini_flash_grok_rates.sql" -->
## Migration 0021_correct_gemini_flash_grok_rates

```sql
-- ============================================================================
-- 0021_correct_gemini_flash_grok_rates — two seed rows to their vendors'
--                                        current lists (extends ADR 0136)
-- ============================================================================
-- 0015 seeded gemini-3.8-flash and grok-4.7 from melch-obs's pricing.toml as
-- unverified estimates. Checked 2026-10-22 against the vendors' lists, both
-- were wrong:
--
--   gemini-3.8-flash  ai.google.dev/gemini-api/docs/pricing (paid, standard):
--                     $0.75 in / $0.075 cached / $3.75 out, thinking billed
--                     as output, through 2026-12-31. Google has announced
--                     $1.50 / $0.15 / $7.50 from 2027-01-01; a flat row cannot
--                     say the date, so that needs its own row change then.
--                     Seed: $0.30 / $2.50 (a placeholder at 3.7's rate).
--   grok-4.7          docs.x.ai/docs/models: $2.00 in / $0.50 cached / $6.00
--                     out under 200k prompt tokens (a request of 200k or more
--                     bills $4.00 / $1.00 / $12.00 for all its tokens, which a
--                     flat row underestimates by half). Seed: $3.00 / $15.00.
--
-- A row changes only while it is still the seed: source melch-obs/pricing.toml,
-- verified_at NULL, and the seed's own rates. A rate an operator set is kept.
--
-- Rows already priced keep what they were priced at: the ledger records the
-- rate in force at write time (db/telemetry.sql). Re-pricing history is a
-- deliberate UPDATE, never a migration. Idempotent; safe to re-run.
-- ============================================================================

UPDATE model_pricing
   SET input_per_mtok = 0.75, output_per_mtok = 3.75, cache_read_per_mtok = 0.075,
       verified_at = '2026-10-22', source = 'ai.google.dev/gemini-api/docs/pricing',
       note = 'Gemini API paid standard tier, checked 2026-10-22; rate through 2026-12-31 (Google lists $1.50 / $0.15 / $7.50 from 2027-01-01)',
       updated_at = now()
 WHERE model = 'gemini-3.8-flash' AND source = 'melch-obs/pricing.toml' AND verified_at IS NULL
   AND input_per_mtok = 0.30 AND output_per_mtok = 2.50;

UPDATE model_pricing
   SET input_per_mtok = 2.00, output_per_mtok = 6.00, cache_read_per_mtok = 0.50,
       verified_at = '2026-10-22', source = 'docs.x.ai/docs/models',
       note = 'xAI first-party, checked 2026-10-22; rate under 200k prompt tokens (a request of 200k or more bills $4.00 / $1.00 / $12.00)',
       updated_at = now()
 WHERE model = 'grok-4.7' AND source = 'melch-obs/pricing.toml' AND verified_at IS NULL
   AND input_per_mtok = 3.00 AND output_per_mtok = 15.00;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (21, '0021_correct_gemini_flash_grok_rates')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0022_typesafe_jev_pricing" source="db/migrations/0022_typesafe_jev_pricing.sql" -->
## Migration 0022_typesafe_jev_pricing

```sql
-- ============================================================================
-- 0022_typesafe_jev_pricing — price rows for TypeSafe Jev (extends ADR 0136;
--                             the provider is ADR 0144)
-- ============================================================================
-- Rows only, in 0017's column layout (USD per million tokens):
--   input_per_mtok        an input token
--   output_per_mtok       0: TypeSafe bills nothing for output today
--                         (docs.typesafe.ai/models, "output tokens are free")
--   cache_read_per_mtok   NULL: no cache on this API
--   cache_write_per_mtok  NULL
--
-- TypeSafe Jev (lib/models/jevAdapter.ts): $42 per billion input tokens,
-- which is $0.042 per million, the same on jev-1.14.0 and jev-1.13.0.
-- `jev-latest` and `jev-preview` are TypeSafe's aliases (both jev-1.14.0 on
-- 2026-10-23); a call made under an alias is priced under the alias, so the
-- aliases get rows too. Checked 2026-10-23 against docs.typesafe.ai/models.
--
-- Through a gateway (Vercel AI Gateway lists $0.042 input, max output 0;
-- OpenRouter bills "the rate on the Jev model page") the rate is the same
-- at the time of writing; an operator whose gateway adds a margin edits the
-- row.
--
-- New rows never overwrite a row that exists: an operator's own rates
-- survive. Nothing secret, nothing personal. Idempotent; safe to re-run.
-- ============================================================================

INSERT INTO model_pricing (model, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, verified_at, source, note) VALUES
  ('jev-latest',  0.042, 0, NULL, NULL, '2026-10-23', 'docs.typesafe.ai/models', 'TypeSafe first-party, checked 2026-10-23; alias of jev-1.14.0; output is free'),
  ('jev-preview', 0.042, 0, NULL, NULL, '2026-10-23', 'docs.typesafe.ai/models', 'TypeSafe first-party, checked 2026-10-23; alias of the newest build (jev-1.14.0); output is free'),
  ('jev-1.14.0',  0.042, 0, NULL, NULL, '2026-10-23', 'docs.typesafe.ai/models', 'TypeSafe first-party, checked 2026-10-23; output is free'),
  ('jev-1.13.0',  0.042, 0, NULL, NULL, '2026-10-23', 'docs.typesafe.ai/models', 'TypeSafe first-party, checked 2026-10-23; output is free')
ON CONFLICT (model) DO NOTHING;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (22, '0022_typesafe_jev_pricing')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0023_memory_embedder" source="db/migrations/0023_memory_embedder.sql" -->
## Migration 0023_memory_embedder

```sql
-- ============================================================================
-- 0023_memory_embedder — the one embedding model a memory store's vectors
--                        come from (ADR 0147)
-- ============================================================================
-- Every vector in adk_memory_facts must come from one model: a different
-- model at the same dimension passes the size check (0007's
-- melchizedek_memory_dimensions) and quietly degrades recall. This table
-- holds one row: the provider, model and dimension the store was first
-- written with. The memory service records it on its first successful
-- insert and refuses, at start, an embedder whose model differs
-- (lib/memory/supabaseMemoryService.ts); switching models means re-embedding
-- the stored facts, never a silent change.
--
-- A gateway's spelling of the same model (google/gemini-embedding-001 for
-- gemini-embedding-001) is the same model: the service compares the last
-- path segment. Two functions serve the Supabase REST path, which reaches
-- tables through RPC here (0007's convention):
--   melchizedek_memory_embedder()                  the row, or none
--   melchizedek_memory_record_embedder(p, m, d)    record it once; a later
--                                                  call changes nothing
--   melchizedek_memory_set_embedder(p, m, d)       overwrite it: what a
--                                                  completed re-embed writes
--                                                  (lib/memory/reembed.ts)
-- Nothing secret, nothing personal. Idempotent; safe to re-run.
-- ============================================================================

CREATE TABLE IF NOT EXISTS melchizedek_memory_embedder (
  one          BOOLEAN     PRIMARY KEY DEFAULT TRUE CHECK (one),
  provider     TEXT        NOT NULL,
  model        TEXT        NOT NULL,
  dimensions   INTEGER     NOT NULL CHECK (dimensions > 0),
  recorded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION melchizedek_memory_embedder()
RETURNS TABLE (provider text, model text, dimensions integer, recorded_at timestamptz)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT provider, model, dimensions, recorded_at FROM melchizedek_memory_embedder WHERE one;
$$;

CREATE OR REPLACE FUNCTION melchizedek_memory_record_embedder(p_provider text, p_model text, p_dimensions integer)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  INSERT INTO melchizedek_memory_embedder (one, provider, model, dimensions)
  VALUES (TRUE, p_provider, p_model, p_dimensions)
  ON CONFLICT (one) DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION melchizedek_memory_set_embedder(p_provider text, p_model text, p_dimensions integer)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  INSERT INTO melchizedek_memory_embedder (one, provider, model, dimensions, recorded_at)
  VALUES (TRUE, p_provider, p_model, p_dimensions, now())
  ON CONFLICT (one) DO UPDATE SET provider = EXCLUDED.provider, model = EXCLUDED.model, dimensions = EXCLUDED.dimensions, recorded_at = now();
$$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (23, '0023_memory_embedder')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0024_image_model_pricing" source="db/migrations/0024_image_model_pricing.sql" -->
## Migration 0024_image_model_pricing

```sql
-- ============================================================================
-- 0024_image_model_pricing — a price row for the image model generate_image
--                            calls (extends ADR 0136)
-- ============================================================================
-- Rows only, in 0017's column layout (USD per million tokens). generate_image
-- (lib/tools/generateImageTool.ts) now traces its call as an llm.request, so
-- the turn's usage holds gemini-3.1-flash-image-preview; without a row the
-- whole turn prices NULL.
--
-- gemini-3.1-flash-image-preview: Google's Gemini API pricing page
-- (aistudio.google.com/docs/pricing, checked 2026-11-06) lists the model as
-- gemini-3.1-flash-image, standard tier: $0.50 in, $3.00 text and thinking
-- out, $60.00 image out. The preview id is not on the page, so verified_at
-- stays NULL (0015's convention). A flat row has one output rate: it holds
-- the image rate, since nearly all of the call's output is the image, so the
-- few text tokens beside it are overcounted. Thinking bills at $3.00.
--
-- New rows never overwrite a row that exists: an operator's own rates
-- survive. Nothing secret, nothing personal. Idempotent; safe to re-run.
-- ============================================================================

INSERT INTO model_pricing (model, input_per_mtok, output_per_mtok, thinking_per_mtok, cache_read_per_mtok, cache_write_per_mtok, verified_at, source, note) VALUES
  ('gemini-3.1-flash-image-preview', 0.50, 60.00, 3.00, NULL, NULL, NULL, 'aistudio.google.com/docs/pricing (as gemini-3.1-flash-image), checked 2026-11-06', 'output at the image rate; text output ($3.00) is overcounted; preview id not on the page')
ON CONFLICT (model) DO NOTHING;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (24, '0024_image_model_pricing')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0025_task_claim_token" source="db/migrations/0025_task_claim_token.sql" -->
## Migration 0025_task_claim_token

```sql
-- ============================================================================
-- 0025_task_claim_token — every claim on a background job has its own identity
--                         (ADR 0157, extends ADR 0021 and ADR 0113)
-- ============================================================================
-- melchizedek_tasks.claim_token  (table from 0009)
--   Written by claimNext in the statement that takes the job, cleared when
--   the job leaves `running`. lease_owner names a worker process; a worker
--   can claim the same job twice, so only this column tells one claim from
--   the next. Every worker mutation matches it.
--
-- It is kept BESIDE `record`, never inside it, so task_get and task_list
-- never show it, and the operator view melchizedek_task_queue (0018) does not
-- select it. It is a fencing value, not a credential: it grants nothing to
-- anyone who cannot already write this table.
--
-- Nullable, with no backfill: a job an older worker holds has no token, and a
-- worker on this release never adopts it. Old workers do not write this
-- column and do not check it, so the fencing holds only once they are drained
-- (the release notes give the order). No new table, so RLS and grants are
-- unchanged. Idempotent; safe to re-run.
-- ============================================================================

ALTER TABLE melchizedek_tasks ADD COLUMN IF NOT EXISTS claim_token TEXT;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (25, '0025_task_claim_token')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0026_run_key" source="db/migrations/0026_run_key.sql" -->
## Migration 0026_run_key

```sql
-- ============================================================================
-- 0026_run_key — the ledger ties a program's run to its steps and its turns
--                (ADR 0159, extends ADR 0139)
-- ============================================================================
-- A run is a trace of steps (spans named `step.execute <name>`, kind 'step'
-- in adk_telemetry; the root step has no parent). Every turn stays a trace
-- of its own and names the run that started it:
--   adk_telemetry.run_id        the run a span belongs to: on each step, and
--                               on a model call made directly under one
--                               (an llm.request outside any turn). NULL on a
--                               turn's own spans.
--   adk_turns.run_id            the run that started the turn
--   adk_turns.run_step_span_id  the step of that run that was active when
--                               the turn started: a span_id in the run's
--                               trace, so a row of adk_telemetry
-- The run id is the caller's own (a date, a job id) or a UUID. All three are
-- NULL outside a run and on every row written before 0026. The partial
-- indexes hold only rows that are in a run.
--
-- `kind` is plain TEXT with no check constraint (0016), so 'step' needs no
-- change to it.
--
-- The ledger tables are optional: db/telemetry.sql creates them, after the
-- migrations, and adds the same columns for a fresh install. This migration
-- upgrades a ledger that already exists in place, and does nothing where
-- there is none. An identifier a caller chose and a span id: no content of a
-- turn. Idempotent; safe to re-run.
-- ============================================================================

DO $run_key$
BEGIN
  IF to_regclass('public.adk_turns') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS run_id           TEXT';
    EXECUTE 'ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS run_step_span_id TEXT';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_adk_turns_run ON adk_turns (run_id, ts) WHERE run_id IS NOT NULL';
  END IF;
  IF to_regclass('public.adk_telemetry') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS run_id TEXT';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_adk_telemetry_run ON adk_telemetry (run_id, ts) WHERE run_id IS NOT NULL';
  END IF;
END
$run_key$;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (26, '0026_run_key')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0027_gemini_4_pricing" source="db/migrations/0027_gemini_4_pricing.sql" -->
## Migration 0027_gemini_4_pricing

```sql
-- ============================================================================
-- 0027_gemini_4_pricing — a price row for gemini-4-hydrogen (extends ADR 0136)
-- ============================================================================
-- Rows only, in 0017's column layout (USD per million tokens). The engine's
-- defaults and shipped syndicates name gemini-4-hydrogen (ADR 0160); without
-- a row a turn that calls it prices NULL, and so does the whole turn.
--
-- gemini-4-hydrogen: ai.google.dev/gemini-api/docs/pricing (paid, standard
-- tier), checked 2026-11-19: $1.50 in / $0.075 cached / $7.50 out, thinking
-- billed as output.
--
-- gemini-3.8-flash keeps its row (0021): ledger rows written on it still
-- price. Google lists its rate at $1.50 / $0.15 / $7.50 from 2027-01-01; that
-- change is a later migration, dated when the rate changes.
--
-- New rows never overwrite a row that exists: an operator's own rates
-- survive. Nothing secret, nothing personal. Idempotent; safe to re-run.
-- ============================================================================

INSERT INTO model_pricing (model, input_per_mtok, output_per_mtok, thinking_per_mtok, cache_read_per_mtok, cache_write_per_mtok, verified_at, source, note) VALUES
  ('gemini-4-hydrogen', 1.50, 7.50, NULL, 0.075, NULL, '2026-11-19', 'ai.google.dev/gemini-api/docs/pricing', 'Gemini API paid standard tier, checked 2026-11-19; thinking billed as output')
ON CONFLICT (model) DO NOTHING;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (27, '0027_gemini_4_pricing')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0028_gemini_4_neon_pricing" source="db/migrations/0028_gemini_4_neon_pricing.sql" -->
## Migration 0028_gemini_4_neon_pricing

```sql
-- ============================================================================
-- 0028_gemini_4_neon_pricing — a price row for gemini-4-neon (extends ADR 0136)
-- ============================================================================
-- Rows only, in 0017's column layout (USD per million tokens). The tier
-- table writes gemini-4-neon for a strong agent on Gemini
-- (lib/modelTiers.ts) and the prompt_writer template names it; without a
-- row a turn that calls it prices NULL, and so does the whole turn.
--
-- gemini-4-neon: ai.google.dev/gemini-api/docs/pricing (paid, standard
-- tier), checked 2026-11-30: $3.00 in / $0.15 cached / $15.00 out, thinking
-- billed as output.
--
-- gemini-4-argon has no row: the same page lists it at $2.00 / $10.00
-- through 2026-11-30 and $4.00 / $20.00 from 2026-12-01, and nothing the
-- package ships names it any more.
--
-- New rows never overwrite a row that exists: an operator's own rates
-- survive. Nothing secret, nothing personal. Idempotent; safe to re-run.
-- ============================================================================

INSERT INTO model_pricing (model, input_per_mtok, output_per_mtok, thinking_per_mtok, cache_read_per_mtok, cache_write_per_mtok, verified_at, source, note) VALUES
  ('gemini-4-neon', 3.00, 15.00, NULL, 0.15, NULL, '2026-11-30', 'ai.google.dev/gemini-api/docs/pricing', 'Gemini API paid standard tier, checked 2026-11-30; thinking billed as output')
ON CONFLICT (model) DO NOTHING;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (28, '0028_gemini_4_neon_pricing')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0029_gemini_decision_pricing" source="db/migrations/0029_gemini_decision_pricing.sql" -->
## Migration 0029_gemini_decision_pricing

```sql
-- ============================================================================
-- 0029_gemini_decision_pricing — a price row for gemini-decision-2 (extends ADR 0136)
-- ============================================================================
-- Rows only, in 0017's column layout (USD per million tokens). A decision
-- file (lib/decisions/) names gemini-decision-2; without a row its calls
-- price NULL.
--
-- gemini-decision-2: aistudio.google.com/docs/models/gemini-decision-2 (paid
-- tier), checked 2026-12-21: $0.10 per million input tokens, text, image,
-- video, audio and PDF alike. It generates no output tokens, so output is 0,
-- and it has no context caching, so the cache rates are NULL. Vercel AI
-- Gateway and OpenRouter list the same rate.
--
-- New rows never overwrite a row that exists: an operator's own rates
-- survive. Nothing secret, nothing personal. Idempotent; safe to re-run.
-- ============================================================================

INSERT INTO model_pricing (model, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, verified_at, source, note) VALUES
  ('gemini-decision-2', 0.10, 0, NULL, NULL, '2026-12-21', 'aistudio.google.com/docs/models/gemini-decision-2', 'Gemini API paid tier, checked 2026-12-21; no output tokens')
ON CONFLICT (model) DO NOTHING;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (29, '0029_gemini_decision_pricing')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="migration-0030_gemini_flash_2027_pricing" source="db/migrations/0030_gemini_flash_2027_pricing.sql" -->
## Migration 0030_gemini_flash_2027_pricing

```sql
-- ============================================================================
-- 0030_gemini_flash_2027_pricing — gemini-3.8-flash at its 2027 rate
--                                  (extends ADR 0136)
-- ============================================================================
-- Google's promotional rate ended 2026-12-31. From 2027-01-01, paid standard
-- tier (ai.google.dev/gemini-api/docs/pricing, checked 2026-12-26): $1.50 in /
-- $0.15 cached / $7.50 out, thinking billed as output. 0021 and 0027 left this
-- change to a later migration.
--
-- NOT BEFORE 2027-01-01: a migration runs once and a flat row holds no date,
-- so applying it early prices December's calls at January's rate.
--
-- The row changes only while it holds 0021's rates and source: a rate an
-- operator set is kept. Rows already priced keep what they were priced at;
-- re-pricing history is a deliberate UPDATE, never a migration. Idempotent;
-- safe to re-run.
-- ============================================================================

UPDATE model_pricing
   SET input_per_mtok = 1.50, output_per_mtok = 7.50, cache_read_per_mtok = 0.15,
       verified_at = '2026-12-26',
       note = 'Gemini API paid standard tier, checked 2026-12-26; rate from 2027-01-01 (it was $0.75 / $0.075 / $3.75 through 2026-12-31)',
       updated_at = now()
 WHERE model = 'gemini-3.8-flash' AND source = 'ai.google.dev/gemini-api/docs/pricing'
   AND input_per_mtok = 0.75 AND output_per_mtok = 3.75;

INSERT INTO melchizedek_schema_version (version, name)
VALUES (30, '0030_gemini_flash_2027_pricing')
ON CONFLICT (version) DO NOTHING;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="telemetry-ddl" source="db/telemetry.sql" -->
## Telemetry ledger (optional)

```sql
-- ============================================================
-- Melchizedek — The observability ledger (TELEMETRY_SUPABASE=true)
-- Idempotent: safe to run on a fresh project AND on one that already has
-- the v1 adk_telemetry table. Run it in the Supabase SQL Editor (or with
-- psql via SUPABASE_DB_URL), THEN re-run db/hardening.sql — it locks these
-- tables down too.
-- ============================================================
--
-- WHY THREE TABLES
-- The engine emits OpenTelemetry spans for every turn and every model
-- call (lib/observability/tracer.ts). By default they print to the console
-- and are gone. With the sink on, lib/observability/supabaseSpanExporter.ts
-- writes them here in three tiers with three lifetimes:
--
--   adk_turns      ONE ROW PER TURN — the system of record. Input, output,
--                  the responding agent, the plan-dispatch route and how it
--                  was decided, errors, tokens, latency split into model vs
--                  tool time, the tool calls WITH their full responses
--                  (the grounding evidence), and the identity that joins the
--                  row to everything else: trace_id, session_id, user_id,
--                  task_id, invocation_id. Plus provenance: config_hash (the
--                  resolved syndicate that ran) and engine_version. Kept
--                  indefinitely; full-text searchable. Eval runs land here
--                  too, tagged eval_* so production views exclude them.
--   adk_telemetry  ONE ROW PER SPAN the ledger keeps — the turn's root, each
--                  agent run, model step (model.call) and provider call
--                  (llm.request), tool call, script run and call, workflow
--                  walk and node run, and each step of a program's run (ADR
--                  0159) — with its parent among them and its
--                  kind, so the turn's span tree is stored (ADR 0139). Per-call
--                  tokens, latency and the agent that made the call; a tool
--                  call's arguments and the start of its result. Small; kept
--                  indefinitely.
--   adk_payloads   FULL REQUEST/RESPONSE PER MODEL CALL — the assembled
--                  prompt (system instruction, history, tool schemas) and the
--                  raw response. 10-100x the size of a turn row and repeats
--                  the history on every call, so it is captured by POLICY
--                  (TELEMETRY_PAYLOADS: errors and fallbacks always, a
--                  deterministic sample of the rest) and EXPIRES (30 days by
--                  default, melchizedek_prune_telemetry() enforces it).
--
-- Join keys: adk_turns.trace_id = adk_telemetry.trace_id = adk_payloads.trace_id = adk_verdicts.ref = adk_labels.ref
--            adk_sessions.id     = app_name || ':' || user_id || ':' || adk_turns.session_id
--            adk_sessions.events[*].invocationId = adk_turns.invocation_id
--
-- Writes go through the service_role key. The anon/authenticated API paths
-- are closed by db/hardening.sql — re-run it after this file.

-- ── adk_telemetry: raw spans (v1 table, upgraded in place) ───────────────
CREATE TABLE IF NOT EXISTS adk_telemetry (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts              TIMESTAMPTZ NOT NULL DEFAULT now(),
  trace_id        TEXT NOT NULL,
  span_id         TEXT NOT NULL,
  span_name       TEXT NOT NULL,          -- 'llm.request' | 'Syndicate Execution: <name>' | 'agent.invoke <name>' | ...
  syndicate       TEXT,                   -- syndicate name, when known
  agent           TEXT,                   -- the agent that made the call / answered the turn
  provider        TEXT,                   -- 'gemini' | 'anthropic' | 'openai' | 'xai' | 'ollama'
  model           TEXT,                   -- model id as declared in YAML
  input_tokens    INTEGER,
  output_tokens   INTEGER,
  thinking_tokens INTEGER,
  latency_ms      DOUBLE PRECISION,
  span            JSONB NOT NULL          -- full span (attributes, events, status)
);
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS session_id     TEXT;
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS user_id        TEXT;
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS task_id        TEXT;
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS invocation_id  TEXT;
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS schema_version SMALLINT NOT NULL DEFAULT 2;

CREATE INDEX IF NOT EXISTS idx_adk_telemetry_ts      ON adk_telemetry (ts DESC);
CREATE INDEX IF NOT EXISTS idx_adk_telemetry_trace   ON adk_telemetry (trace_id);
CREATE INDEX IF NOT EXISTS idx_adk_telemetry_session ON adk_telemetry (session_id);

-- The span tree (migration 0016_span_tree, ADR 0139), for a fresh install;
-- 0016 adds the same columns to a ledger that already exists:
--   parent_span_id      the nearest ancestor span the ledger keeps; NULL for a root
--   kind                turn | agent | model | tool | script | node | step
--   error               the span failed (status, error code, a tool's error response)
--   cache_read_tokens   parts of input_tokens read from / written to the
--   cache_write_tokens  provider's prompt cache: one call's, or a root's sum
-- All NULL on rows written before 0016. Tokens and cost sit on llm.request
-- rows (and a root's on the root): a model.call row carries neither, so a
-- trace's rows sum without counting a call twice.
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS parent_span_id     TEXT;
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS kind               TEXT;
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS error              BOOLEAN;
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS cache_read_tokens  INTEGER;
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS cache_write_tokens INTEGER;
CREATE INDEX IF NOT EXISTS idx_adk_telemetry_parent ON adk_telemetry (trace_id, parent_span_id);

-- The run key (migration 0026_run_key, ADR 0159), for a fresh install; 0026
-- adds the same column to a ledger that already exists:
--   run_id   the run a span belongs to: on each of its steps (kind 'step',
--            the root step has no parent) and on a model call made directly
--            under one. NULL on a turn's own spans (the turn's row in
--            adk_turns names its run) and on every row written before 0026.
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS run_id TEXT;
CREATE INDEX IF NOT EXISTS idx_adk_telemetry_run ON adk_telemetry (run_id, ts) WHERE run_id IS NOT NULL;

-- ── adk_turns: one row per turn — the system of record ───────────────────
CREATE TABLE IF NOT EXISTS adk_turns (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts                 TIMESTAMPTZ NOT NULL,
  trace_id           TEXT NOT NULL,
  span_id            TEXT NOT NULL,
  -- identity
  session_id         TEXT,                -- the A2A contextId / CLI session id
  user_id            TEXT,                -- hashed caller silo (a2a-<keyhash>[/<siteUserId>])
  task_id            TEXT,                -- the A2A task
  invocation_id      TEXT,                -- ADK invocation: matches adk_sessions.events[*].invocationId
  -- what ran
  syndicate          TEXT NOT NULL,
  stage              TEXT NOT NULL DEFAULT 'delegate',  -- delegate | dispatch | classify | judge
  agent              TEXT,                -- the agent whose text became the answer
  route              TEXT,                -- plan-dispatch: the specialist chosen
  route_reason       TEXT,
  route_fell_back    BOOLEAN,
  route_via_override BOOLEAN,
  relay_fallback     BOOLEAN NOT NULL DEFAULT false,  -- DELEGATE: last tool result relayed verbatim
  -- the exchange
  input              TEXT,
  output             TEXT,
  error_code         TEXT,
  error_message      TEXT,
  -- cost and time
  input_tokens       INTEGER,
  output_tokens      INTEGER,
  thinking_tokens    INTEGER,
  latency_ms         DOUBLE PRECISION,
  model_ms           DOUBLE PRECISION,    -- summed llm.request durations
  tool_ms            DOUBLE PRECISION,    -- summed ADK execute_tool durations
  llm_calls          INTEGER,
  tool_calls         INTEGER,
  models             TEXT[],
  -- evidence: [{name, tool, args, data}] — the full tool responses the answer was built from
  tool_events        JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- provenance
  config_hash        TEXT,                -- lib/observability/lineage.ts configDigest()
  engine_version     TEXT,                -- "<package version>+<commit>"
  -- eval tagging (null on production traffic)
  eval_run           TEXT,
  eval_suite         TEXT,
  eval_case          TEXT,
  eval_variant       TEXT,
  eval_trial         INTEGER,
  -- everything else the span carried
  attributes         JSONB NOT NULL DEFAULT '{}'::jsonb,
  schema_version     SMALLINT NOT NULL DEFAULT 2,
  -- search
  search             TSVECTOR GENERATED ALWAYS AS
                       (to_tsvector('english', coalesce(input, '') || ' ' || coalesce(output, ''))) STORED,
  UNIQUE (trace_id, span_id)
);

-- Cache tokens summed over the turn's calls (migration 0016, ADR 0139).
ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS cache_read_tokens  INTEGER;
ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS cache_write_tokens INTEGER;

-- The run that started the turn and the step of it that was active, a span
-- id in the run's own trace (migration 0026_run_key, ADR 0159). NULL for a
-- turn outside a run, and on every row written before 0026.
ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS run_id           TEXT;
ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS run_step_span_id TEXT;

CREATE INDEX IF NOT EXISTS idx_adk_turns_ts        ON adk_turns (ts DESC);
CREATE INDEX IF NOT EXISTS idx_adk_turns_trace     ON adk_turns (trace_id);
CREATE INDEX IF NOT EXISTS idx_adk_turns_session   ON adk_turns (session_id, ts);
CREATE INDEX IF NOT EXISTS idx_adk_turns_user      ON adk_turns (user_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_adk_turns_syndicate ON adk_turns (syndicate, ts DESC);
CREATE INDEX IF NOT EXISTS idx_adk_turns_route     ON adk_turns (route);
CREATE INDEX IF NOT EXISTS idx_adk_turns_eval_run  ON adk_turns (eval_run);
CREATE INDEX IF NOT EXISTS idx_adk_turns_run       ON adk_turns (run_id, ts) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_adk_turns_search    ON adk_turns USING gin (search);

-- ── Surface identity: WHERE the turn came from ───────────────────────────
-- The ledger's own identity columns describe the SERVER's view of a turn
-- (conversation, credential, task). They cannot say which Discord channel
-- asked, because the contextId is an opaque conversation key and user_id is
-- the caller's credential hash. A caller may name its own surface with the
-- optional X-Surface-* request headers; the server validates them, stamps
-- them on the root span, and they land here.
--
-- Deliberately additive and deliberately NOT tied to memory: the X-User-Id
-- header silos long-term memory, so using it to carry a Discord author id
-- would give every human their own memory silo and change what the agent
-- remembers. Observability must not change behavior, so this is a separate
-- channel that only ever reaches telemetry.
--
-- surface_user is a PSEUDONYM, not an account id: callers are expected to
-- send a salted hash, so a channel's traffic
-- stays sliceable without the ledger holding a platform identity.
ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS surface         TEXT;  -- 'discord' | 'cli' | 'web' | ...
ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS surface_guild   TEXT;  -- Discord guild (server) id
ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS surface_channel TEXT;  -- Discord channel id
ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS surface_user    TEXT;  -- salted hash of the asker

CREATE INDEX IF NOT EXISTS idx_adk_turns_surface_channel
  ON adk_turns (surface, surface_channel, ts DESC);
CREATE INDEX IF NOT EXISTS idx_adk_turns_surface_user
  ON adk_turns (surface, surface_user, ts DESC);
-- Note for anyone applying these ALTERs by hand rather than re-running this
-- file: adk_turns_production below is `SELECT *`, and Postgres expands that
-- at CREATE time. It does not gain these columns until it is re-created, so
-- run the whole file, in order.

-- ── Cost: dollars per turn and per model call (ADR 0136) ─────────────────
-- cost_usd is filled at write time by the trigger below from model_pricing
-- (db/migrations/0015_model_pricing.sql), so both sinks and a replayed
-- dead-letter spool get it, and the price table is the one source:
--   adk_telemetry  an llm.request row: its model and tokens, cache reads and
--                  writes at their own rates (migration 0017). A root row: the
--                  turn's per-model usage on the span (syndicate.usage). Any
--                  other row (an agent run, a model step, a tool call): NULL.
--   adk_turns      the turn's per-model usage (attributes->'syndicate.usage',
--                  the tracer sums each model's calls), so a turn that used
--                  two models is priced per model, input summed per call.
-- NULL when a model has no price row (a partial sum would read as the
-- total), or when the row carries no usage (a row written before this
-- column). A value the writer set itself is kept. The rate in force at
-- write time is the rate recorded: a later price change does not rewrite
-- history. Re-price on purpose with an UPDATE ... SET cost_usd = ... .
ALTER TABLE adk_turns     ADD COLUMN IF NOT EXISTS cost_usd NUMERIC;
ALTER TABLE adk_telemetry ADD COLUMN IF NOT EXISTS cost_usd NUMERIC;

-- SECURITY DEFINER: the inserting role (service_role, or an application's
-- own role) need not be able to execute the pricing functions or read
-- model_pricing. Each reads only NEW and the price table. Unreadable usage
-- leaves the cost NULL; it never fails the insert.
CREATE OR REPLACE FUNCTION melchizedek_usage_text_cost(usage_text TEXT)
RETURNS NUMERIC
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF usage_text IS NULL OR to_regclass('model_pricing') IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN melchizedek_usage_cost(usage_text::jsonb);
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION melchizedek_turns_cost()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.cost_usd IS NULL THEN
    NEW.cost_usd := melchizedek_usage_text_cost(NEW.attributes->>'syndicate.usage');
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION melchizedek_telemetry_cost()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.cost_usd IS NOT NULL OR to_regclass('model_pricing') IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.model IS NOT NULL THEN
    NEW.cost_usd := melchizedek_cost_usd(NEW.model, NEW.input_tokens, NEW.output_tokens, NEW.thinking_tokens,
                                         NEW.cache_read_tokens::bigint, NEW.cache_write_tokens::bigint);
  ELSE
    NEW.cost_usd := melchizedek_usage_text_cost(NEW.span->'attributes'->>'syndicate.usage');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS melchizedek_turns_cost ON adk_turns;
CREATE TRIGGER melchizedek_turns_cost BEFORE INSERT ON adk_turns
  FOR EACH ROW EXECUTE FUNCTION melchizedek_turns_cost();
DROP TRIGGER IF EXISTS melchizedek_telemetry_cost ON adk_telemetry;
CREATE TRIGGER melchizedek_telemetry_cost BEFORE INSERT ON adk_telemetry
  FOR EACH ROW EXECUTE FUNCTION melchizedek_telemetry_cost();

-- ── adk_payloads: full prompt/response per model call, by policy, expiring ─
CREATE TABLE IF NOT EXISTS adk_payloads (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts              TIMESTAMPTZ NOT NULL,
  trace_id        TEXT NOT NULL,
  span_id         TEXT NOT NULL,
  session_id      TEXT,
  invocation_id   TEXT,
  agent           TEXT,
  provider        TEXT,
  model           TEXT,
  reason          TEXT NOT NULL,          -- 'error' | 'fallback' | 'sample' | 'all'
  request         JSONB,                  -- the assembled model request (system instruction, history, tools)
  response        JSONB,                  -- the raw model response
  request_chars   INTEGER,
  response_chars  INTEGER,
  expires_at      TIMESTAMPTZ NOT NULL DEFAULT now() + interval '30 days',
  schema_version  SMALLINT NOT NULL DEFAULT 2,
  UNIQUE (trace_id, span_id)
);

CREATE INDEX IF NOT EXISTS idx_adk_payloads_trace   ON adk_payloads (trace_id);
CREATE INDEX IF NOT EXISTS idx_adk_payloads_expires ON adk_payloads (expires_at);
CREATE INDEX IF NOT EXISTS idx_adk_payloads_session ON adk_payloads (session_id);

-- ── Retention ─────────────────────────────────────────────────────────────
-- Payloads expire by row; turns and raw spans are kept unless a turn_days
-- bound is passed. SECURITY DEFINER so a scheduled job can run it; revoked
-- from the API roles by db/hardening.sql.
CREATE OR REPLACE FUNCTION melchizedek_prune_telemetry(turn_days INTEGER DEFAULT NULL)
RETURNS TABLE(payloads_deleted BIGINT, turns_deleted BIGINT, spans_deleted BIGINT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  p BIGINT := 0; t BIGINT := 0; s BIGINT := 0;
BEGIN
  DELETE FROM adk_payloads WHERE expires_at < now();
  GET DIAGNOSTICS p = ROW_COUNT;
  IF turn_days IS NOT NULL THEN
    DELETE FROM adk_turns WHERE ts < now() - make_interval(days => turn_days);
    GET DIAGNOSTICS t = ROW_COUNT;
    DELETE FROM adk_telemetry WHERE ts < now() - make_interval(days => turn_days);
    GET DIAGNOSTICS s = ROW_COUNT;
  END IF;
  RETURN QUERY SELECT p, t, s;
END;
$$;

-- Nightly prune when pg_cron is available (Supabase: Database → Extensions →
-- pg_cron). Without it, run `npm run telemetry:prune` on a schedule instead.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('melchizedek-prune-telemetry', '17 3 * * *',
                          'SELECT melchizedek_prune_telemetry()');
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron schedule skipped: %', SQLERRM;
END
$cron$;

-- ── A production-only view: the turns a user actually received ───────────
-- Excludes eval traffic, judge calls, and the plan-dispatch classifier's
-- own turn (stage 'classify' — joinable to its dispatch row by task_id).
CREATE OR REPLACE VIEW adk_turns_production AS
  SELECT * FROM adk_turns
  WHERE eval_run IS NULL AND stage IN ('delegate', 'dispatch');

-- ── adk_verdicts: eval-judge verdicts, persisted ─────────────────────────
-- One row per (turn, judge, run). A re-judge with a new rubric is a new
-- run_id beside the old one, never an overwrite: judge_hash and
-- dataset_hash say exactly what graded what. `ref` is the turn's trace_id
-- when it has one, else a session key — so verdicts on session-sourced
-- exchanges persist too.
CREATE TABLE IF NOT EXISTS adk_verdicts (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts              TIMESTAMPTZ NOT NULL DEFAULT now(),
  ref             TEXT NOT NULL,          -- trace_id, or 'session:<id>:<n>'
  trace_id        TEXT,
  run_id          TEXT NOT NULL,
  record_id       TEXT,
  suite           TEXT NOT NULL,
  case_id         TEXT,
  variant         TEXT,
  trial           INTEGER,
  judge           TEXT NOT NULL,          -- the judge label in the suite
  judge_kind      TEXT NOT NULL,          -- programmatic | llm | golden | pairwise
  judge_hash      TEXT,                   -- rubric + model + thresholds + script
  judge_model     TEXT,
  dataset_hash    TEXT,
  config_hash     TEXT,                   -- of the syndicate that produced the turn
  passed          BOOLEAN,
  score           DOUBLE PRECISION,
  fields          JSONB NOT NULL DEFAULT '{}'::jsonb,
  rationale       TEXT,
  error           TEXT,
  judge_tokens    INTEGER,
  schema_version  SMALLINT NOT NULL DEFAULT 2,
  UNIQUE (ref, judge, run_id)
);
CREATE INDEX IF NOT EXISTS idx_adk_verdicts_ref   ON adk_verdicts (ref);
CREATE INDEX IF NOT EXISTS idx_adk_verdicts_trace ON adk_verdicts (trace_id);
CREATE INDEX IF NOT EXISTS idx_adk_verdicts_run   ON adk_verdicts (run_id);
CREATE INDEX IF NOT EXISTS idx_adk_verdicts_judge ON adk_verdicts (suite, judge, ts DESC);

-- ── adk_labels: human judgments, the calibration ground truth ─────────────
-- An eval harness's labelling tool writes here. A label outlives every re-judge of the
-- same turn; judge-versus-human agreement (Cohen's kappa) is computed by
-- joining on ref.
CREATE TABLE IF NOT EXISTS adk_labels (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts              TIMESTAMPTZ NOT NULL DEFAULT now(),
  ref             TEXT NOT NULL,
  trace_id        TEXT,
  labeler         TEXT NOT NULL,
  judge           TEXT,                   -- the judge this label calibrates; NULL = all
  suite           TEXT,
  run_id          TEXT,
  case_id         TEXT,
  variant         TEXT,
  passed          BOOLEAN,
  score           DOUBLE PRECISION,
  fields          JSONB NOT NULL DEFAULT '{}'::jsonb,
  note            TEXT,
  schema_version  SMALLINT NOT NULL DEFAULT 2,
  UNIQUE (ref, labeler, judge)
);
CREATE INDEX IF NOT EXISTS idx_adk_labels_ref ON adk_labels (ref);

-- ── Semantic search over turns ───────────────────────────────────────────
-- The same embedding model and dimensions as long-term memory
-- (lib/config.ts EMBEDDING_MODEL / EMBEDDING_DIMENSIONS). Rows are embedded
-- by `npm run telemetry:embed` (a job, not the exporter — inference stays
-- off the export path); match_turns queries them.
ALTER TABLE adk_turns ADD COLUMN IF NOT EXISTS embedding vector(768);
DO $idx$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_adk_turns_embedding') THEN
    BEGIN
      EXECUTE 'CREATE INDEX idx_adk_turns_embedding ON adk_turns USING hnsw (embedding vector_cosine_ops)';
    EXCEPTION WHEN OTHERS THEN
      EXECUTE 'CREATE INDEX idx_adk_turns_embedding ON adk_turns USING ivfflat (embedding vector_cosine_ops) WITH (lists = 50)';
    END;
  END IF;
END
$idx$;

CREATE OR REPLACE FUNCTION match_turns(
  query_embedding vector(768),
  match_count INTEGER DEFAULT 20,
  since TIMESTAMPTZ DEFAULT NULL,
  filter_syndicate TEXT DEFAULT NULL,
  filter_route TEXT DEFAULT NULL,
  include_evals BOOLEAN DEFAULT false
)
RETURNS TABLE(
  id BIGINT, ts TIMESTAMPTZ, trace_id TEXT, session_id TEXT, syndicate TEXT, stage TEXT, route TEXT, agent TEXT,
  input TEXT, output TEXT, latency_ms DOUBLE PRECISION, similarity DOUBLE PRECISION
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.id, t.ts, t.trace_id, t.session_id, t.syndicate, t.stage, t.route, t.agent, t.input, t.output, t.latency_ms,
         1 - (t.embedding <=> query_embedding) AS similarity
  FROM adk_turns t
  WHERE t.embedding IS NOT NULL
    AND t.stage IN ('delegate', 'dispatch')
    AND (include_evals OR t.eval_run IS NULL)
    AND (since IS NULL OR t.ts >= since)
    AND (filter_syndicate IS NULL OR t.syndicate = filter_syndicate)
    AND (filter_route IS NULL OR t.route = filter_route)
  ORDER BY t.embedding <=> query_embedding
  LIMIT match_count;
$$;

-- ── KPI views ─────────────────────────────────────────────────────────────
-- Standing daily aggregates over production turns and persisted verdicts,
-- for dashboards (Supabase charts, Metabase, Grafana) and the alert job.
CREATE OR REPLACE VIEW adk_kpi_daily AS
  SELECT date_trunc('day', ts) AS day,
         syndicate,
         count(*)                                           AS turns,
         count(DISTINCT session_id)                         AS sessions,
         count(DISTINCT user_id)                            AS users,
         avg((error_code IS NOT NULL)::int)                 AS error_rate,
         avg(coalesce(route_fell_back, false)::int)         AS route_fallback_rate,
         avg(relay_fallback::int)                           AS relay_fallback_rate,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms)  AS p50_ms,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_ms,
         sum(input_tokens)                                  AS input_tokens,
         sum(output_tokens)                                 AS output_tokens,
         sum(thinking_tokens)                               AS thinking_tokens,
         avg(llm_calls)                                     AS avg_llm_calls,
         avg(tool_calls)                                    AS avg_tool_calls,
         sum(cost_usd)                                      AS cost_usd
  FROM adk_turns_production
  GROUP BY 1, 2;

CREATE OR REPLACE VIEW adk_kpi_routes_daily AS
  SELECT date_trunc('day', ts) AS day,
         syndicate,
         coalesce(route, agent) AS route,
         count(*)                                           AS turns,
         avg((error_code IS NOT NULL)::int)                 AS error_rate,
         avg(coalesce(route_fell_back, false)::int)         AS route_fallback_rate,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_ms,
         avg(latency_ms)                                    AS mean_ms,
         sum(input_tokens + output_tokens)                  AS tokens
  FROM adk_turns_production
  GROUP BY 1, 2, 3;

CREATE OR REPLACE VIEW adk_kpi_judges_daily AS
  SELECT date_trunc('day', v.ts) AS day,
         v.suite, v.judge, v.judge_kind, v.variant,
         count(*)                                  AS verdicts,
         avg(v.passed::int)                        AS pass_rate,
         avg(v.score)                              AS mean_score,
         count(*) FILTER (WHERE v.error IS NOT NULL) AS judge_errors
  FROM adk_verdicts v
  GROUP BY 1, 2, 3, 4, 5;

-- Hourly variant for alerts: the last N hours at a glance.
CREATE OR REPLACE VIEW adk_kpi_hourly AS
  SELECT date_trunc('hour', ts) AS hour,
         syndicate,
         count(*)                                           AS turns,
         avg((error_code IS NOT NULL)::int)                 AS error_rate,
         avg(coalesce(route_fell_back, false)::int)         AS route_fallback_rate,
         avg(relay_fallback::int)                           AS relay_fallback_rate,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_ms,
         sum(input_tokens + output_tokens)                  AS tokens
  FROM adk_turns_production
  GROUP BY 1, 2;
```
<!-- /wiki:generated -->

<!-- wiki:generated section="hardening-ddl" source="db/hardening.sql" -->
## Hardening (RLS)

```sql
-- ============================================================
-- Melchizedek — Database Hardening (run AFTER the numbered migrations in
-- db/migrations/ and, if upgrading, after db/memory_v2.sql — order with
-- memory_v2 does not matter; the function revoke below handles either
-- signature). `npm run db -- apply` runs it last; it is idempotent.
-- ============================================================
--
-- WHY THIS EXISTS
-- In a default Supabase project, tables created in the `public` schema are
-- exposed through the auto-generated REST API (PostgREST) and are readable/
-- writable with the widely-distributed `anon` key whenever Row-Level
-- Security is disabled. Melchizedek's `adk_sessions` (conversation
-- transcripts), `adk_memory_facts` (distilled user facts) and
-- `adk_agent_registry` (the agent definitions the A2A server boots from)
-- must never be reachable that way. The registry is the sharpest of the
-- three: anon write access there means replacing an agent's instruction and
-- tool list, i.e. taking over every server that boots `registry:<id>`.
--
-- WHAT EACH TIER BUYS — BE HONEST WITH YOURSELF ABOUT THIS:
--   Tier 1 (this file): closes the anon/authenticated API paths entirely.
--     The Melchizedek server itself connects with the service_role key,
--     which BYPASSES RLS by design — so tier 1 does not constrain the
--     server; it constrains everyone else.
--   Tier 2 (documented at the bottom, not enabled by default): a dedicated
--     runtime role bound by RLS policies scoped to one user_key per
--     request. This constrains the server too — a bug in application code
--     cannot read across silos. It requires connecting via a direct
--     Postgres role instead of the service_role REST client.
--
-- The A2A server checks at boot whether this file has been applied and
-- prints a prominent warning if not (see lib/persistence/supabaseProvider.ts).

-- ── The API roles ────────────────────────────────────────────────────────
-- anon and authenticated are Supabase's PostgREST roles. Plain Postgres and
-- embedded Postgres (PGlite) have no REST API and normally no such roles;
-- there, the PUBLIC revokes and RLS below are the whole lockdown, and the
-- revokes by role name are skipped rather than failing. These two helpers
-- live in pg_temp: they exist for this session only and leave nothing behind.
CREATE OR REPLACE FUNCTION pg_temp.melchizedek_api_roles() RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(quote_ident(rolname), ', ' ORDER BY rolname)
  FROM pg_roles WHERE rolname IN ('anon', 'authenticated');
$$;

CREATE OR REPLACE FUNCTION pg_temp.melchizedek_revoke_api(target text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE roles text := pg_temp.melchizedek_api_roles();
BEGIN
  IF roles IS NOT NULL THEN
    EXECUTE format('REVOKE ALL ON %s FROM %s', target, roles);
  END IF;
END $$;

-- ── Tier 1: lock the public API paths ────────────────────────────────────

-- Enable RLS. With RLS on and NO policies defined, anon/authenticated get
-- deny-by-default. service_role is unaffected (it bypasses RLS).
ALTER TABLE adk_memory_facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE adk_sessions     ENABLE ROW LEVEL SECURITY;
-- The store's one embedder row (migration 0023) names a model, nothing personal; locked all the same.
ALTER TABLE IF EXISTS melchizedek_memory_embedder ENABLE ROW LEVEL SECURITY;

-- Belt and suspenders: also revoke the default table privileges from the
-- API roles, so even a future accidentally-created permissive policy
-- cannot re-expose the tables.
DO $$
BEGIN
  PERFORM pg_temp.melchizedek_revoke_api('adk_memory_facts');
  PERFORM pg_temp.melchizedek_revoke_api('adk_sessions');
  IF to_regclass('melchizedek_memory_embedder') IS NOT NULL THEN
    PERFORM pg_temp.melchizedek_revoke_api('melchizedek_memory_embedder');
  END IF;
END $$;

-- Optional observability ledger (db/telemetry.sql). Guarded: the tables only
-- exist when the operator opted into TELEMETRY_SUPABASE. adk_turns holds
-- user input and output, adk_payloads full prompts — same lockdown as the
-- transcript tables, for the same reason.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['adk_telemetry', 'adk_turns', 'adk_payloads', 'adk_verdicts', 'adk_labels',
                            'adk_session_events', 'adk_a2a_tasks', 'melchizedek_usage', 'melchizedek_audit',
                            'model_pricing'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
      PERFORM pg_temp.melchizedek_revoke_api(format('%I', t));
    END IF;
  END LOOP;
  -- The production view and the retention function read/delete those
  -- tables on behalf of the caller; neither belongs on the public API.
  -- So does the job queue's read model (migration 0018).
  FOREACH t IN ARRAY ARRAY['adk_turns_production', 'adk_kpi_daily', 'adk_kpi_routes_daily', 'adk_kpi_judges_daily', 'adk_kpi_hourly',
                            'melchizedek_task_queue'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      PERFORM pg_temp.melchizedek_revoke_api(format('%I', t));
    END IF;
  END LOOP;
  -- Function privileges for these are handled in the FUNCTIONS block below.
END $$;

-- Schema bookkeeping (db/migrations). Nothing secret, but nothing the public
-- API needs either.
DO $$
BEGIN
  IF to_regclass('public.melchizedek_schema_version') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE melchizedek_schema_version ENABLE ROW LEVEL SECURITY';
    PERFORM pg_temp.melchizedek_revoke_api('melchizedek_schema_version');
  END IF;
END $$;

-- Agent registry (adk_agent_registry). Guarded the same way: the table
-- only exists in deployments that boot syndicates with `registry:<id>`.
-- Read exposure leaks every system prompt; write exposure is agent takeover.
DO $$
BEGIN
  IF to_regclass('public.adk_agent_registry') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE adk_agent_registry ENABLE ROW LEVEL SECURITY';
    PERFORM pg_temp.melchizedek_revoke_api('adk_agent_registry');
  END IF;
  -- The task tools' lists and job queue (migration 0009).
  IF to_regclass('public.melchizedek_tasks') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE melchizedek_tasks ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE melchizedek_task_owners ENABLE ROW LEVEL SECURITY';
    PERFORM pg_temp.melchizedek_revoke_api('melchizedek_tasks, melchizedek_task_owners');
  END IF;
  -- The memory processed marker (migration 0007): identifiers only.
  IF to_regclass('public.melchizedek_memory_ingest') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE melchizedek_memory_ingest ENABLE ROW LEVEL SECURITY';
    PERFORM pg_temp.melchizedek_revoke_api('melchizedek_memory_ingest');
  END IF;
  -- Third-party tokens held for tools (migration 0013): ciphertext only,
  -- still nothing an API role should read.
  IF to_regclass('public.melchizedek_tool_credentials') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE melchizedek_tool_credentials ENABLE ROW LEVEL SECURITY';
    PERFORM pg_temp.melchizedek_revoke_api('melchizedek_tool_credentials');
  END IF;
  -- Its history (migration 0005): every definition an id has held.
  IF to_regclass('public.adk_agent_registry_versions') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE adk_agent_registry_versions ENABLE ROW LEVEL SECURITY';
    PERFORM pg_temp.melchizedek_revoke_api('adk_agent_registry_versions');
  END IF;
END $$;

-- ── FUNCTIONS: no API role may execute them ──────────────────────────────
-- Postgres grants EXECUTE on every new function to PUBLIC, and anon and
-- authenticated inherit PUBLIC — so revoking from those two roles BY NAME
-- alone would leave the PUBLIC grant in force. Two
-- of these are SECURITY DEFINER (they bypass RLS): through the anon key,
-- match_turns would read stored conversations and the prune functions would
-- delete the ledger and sessions. Revoke from PUBLIC as well, then grant
-- back to service_role only (the server's role; it is not a superuser and
-- would otherwise lose access too).
--
-- Every overload of every melchizedek function is covered by name, so this
-- works on any schema version.
DO $$
DECLARE
  fn regprocedure;
  has_service_role boolean := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role');
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('match_memory_facts', 'match_turns', 'melchizedek_prune_telemetry',
                        'melchizedek_prune_sessions', 'melchizedek_rls_status',
                        'melchizedek_erase_scope', 'melchizedek_usage_add', 'melchizedek_prune_usage',
                        'melchizedek_registry_hash', 'melchizedek_registry_record',
                        'melchizedek_registry_versions_immutable', 'melchizedek_registry_publish',
                        'melchizedek_registry_activate', 'melchizedek_memory_commit',
                        'melchizedek_memory_dimensions', 'melchizedek_prune_memory_ingest',
                        'melchizedek_prune_memory', 'melchizedek_prune_audit',
                        'melchizedek_cost_usd', 'melchizedek_usage_cost', 'melchizedek_usage_text_cost',
                        'melchizedek_turns_cost', 'melchizedek_telemetry_cost')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    PERFORM pg_temp.melchizedek_revoke_api(format('FUNCTION %s', fn));
    IF has_service_role THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
    END IF;
  END LOOP;
END $$;

-- ── Boot-time verification hook ──────────────────────────────────────────
-- The server calls this to confirm hardening is applied. SECURITY DEFINER
-- so it can read pg_class regardless of caller privileges; it exposes
-- nothing but two booleans.
CREATE OR REPLACE FUNCTION melchizedek_rls_status()
RETURNS TABLE(table_name text, rls_enabled boolean)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT c.relname::text, c.relrowsecurity
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname IN ('adk_memory_facts', 'adk_sessions', 'adk_telemetry',
                      'adk_turns', 'adk_payloads', 'adk_verdicts', 'adk_labels',
                      'adk_agent_registry', 'adk_agent_registry_versions',
                      'adk_session_events', 'adk_a2a_tasks', 'melchizedek_usage',
                      'melchizedek_memory_ingest', 'melchizedek_tasks', 'melchizedek_task_owners',
                      'melchizedek_audit', 'melchizedek_tool_credentials');
$$;

REVOKE ALL ON FUNCTION melchizedek_rls_status() FROM PUBLIC;
DO $$
BEGIN
  PERFORM pg_temp.melchizedek_revoke_api('FUNCTION melchizedek_rls_status()');
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION melchizedek_rls_status() TO service_role;
  END IF;
END $$;

-- Verify (each must return false):
--   SELECT has_function_privilege('anon', 'match_turns(vector,integer,timestamptz,text,text,boolean)', 'EXECUTE');
--   SELECT has_function_privilege('anon', 'melchizedek_prune_telemetry(integer)', 'EXECUTE');
--   SELECT has_function_privilege('anon', 'melchizedek_prune_sessions()', 'EXECUTE');

-- ── Tier 2 (optional, for sensitive deployments): constrain the server ───
-- Left commented out because it requires an application change: the server
-- must connect as this role (direct Postgres connection string, not the
-- service_role REST client) and set `app.user_key` per transaction:
--
--   SET LOCAL app.user_key = 'melchizedek-a2a/a2a-<keyhash>/<userId>';
--
-- With that in place, even buggy application code cannot read or delete
-- another silo's rows — the database refuses.
--
-- CREATE ROLE melchizedek_app LOGIN PASSWORD '<strong-password>';
-- GRANT USAGE ON SCHEMA public TO melchizedek_app;
-- GRANT SELECT, INSERT, DELETE ON adk_memory_facts TO melchizedek_app;
-- GRANT SELECT, INSERT, UPDATE, DELETE ON adk_sessions TO melchizedek_app;
--
-- CREATE POLICY memory_silo ON adk_memory_facts
--   FOR ALL TO melchizedek_app
--   USING (user_key = current_setting('app.user_key', true))
--   WITH CHECK (user_key = current_setting('app.user_key', true));
--
-- CREATE POLICY session_silo ON adk_sessions
--   FOR ALL TO melchizedek_app
--   USING (user_id = split_part(current_setting('app.user_key', true), '/', 2))
--   WITH CHECK (user_id = split_part(current_setting('app.user_key', true), '/', 2));
```
<!-- /wiki:generated -->

<!-- wiki:generated section="memory-ddl" source="db/memory_v2.sql" -->
## Upgrade path for databases created before the migrations

```sql
-- ============================================================================
-- memory_v2.sql — structured memory records for adk_memory_facts
--
-- An upgrade for a database created before the numbered migrations in
-- db/migrations/ (a fresh install gets these columns from them). Idempotent;
-- safe to re-run. Existing rows survive: old facts get
-- status 'active', empty keys, and NULL tag/date/source — they keep working
-- as plain semantic memories.
--
-- What this adds:
--   * structured columns: tag, fact_date, source, status, keys, superseded_by
--   * indexes for the two non-semantic recall channels (keys, dates)
--   * match_memory_facts v2 — same call signature, now returns the
--     structured columns so the service can re-rank and relabel.
-- ============================================================================

-- 1. Structured record columns
ALTER TABLE adk_memory_facts
  ADD COLUMN IF NOT EXISTS tag TEXT,
  ADD COLUMN IF NOT EXISTS fact_date DATE,
  ADD COLUMN IF NOT EXISTS source TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS keys TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS superseded_by UUID;

-- 2. Recall-channel indexes: entity keys (GIN) and dates (btree, per user)
CREATE INDEX IF NOT EXISTS adk_memory_facts_keys_idx
  ON adk_memory_facts USING gin (keys);
CREATE INDEX IF NOT EXISTS adk_memory_facts_date_idx
  ON adk_memory_facts (user_key, fact_date);

-- 3. match_memory_facts v2 — drop every prior signature first (Postgres
--    overloads functions by argument list; leaving an old one creates an
--    ambiguous call).
DROP FUNCTION IF EXISTS match_memory_facts(vector, int, text);
DROP FUNCTION IF EXISTS match_memory_facts(vector, text, int);

CREATE OR REPLACE FUNCTION match_memory_facts (
  query_embedding vector(768),
  filter_user_key text,
  match_count int DEFAULT 10
) RETURNS TABLE (
  id UUID,
  user_key TEXT,
  fact TEXT,
  tag TEXT,
  fact_date DATE,
  source TEXT,
  status TEXT,
  keys TEXT[],
  created_at TIMESTAMPTZ,
  similarity float
)
LANGUAGE plpgsql
AS $$
BEGIN
  IF filter_user_key IS NULL THEN
    RAISE EXCEPTION 'filter_user_key is required';
  END IF;
  RETURN QUERY
  SELECT
    adk_memory_facts.id,
    adk_memory_facts.user_key,
    adk_memory_facts.fact,
    adk_memory_facts.tag,
    adk_memory_facts.fact_date,
    adk_memory_facts.source,
    adk_memory_facts.status,
    adk_memory_facts.keys,
    adk_memory_facts.created_at,
    1 - (adk_memory_facts.embedding <=> query_embedding) AS similarity
  FROM adk_memory_facts
  WHERE adk_memory_facts.user_key = filter_user_key
  ORDER BY adk_memory_facts.embedding <=> query_embedding
  LIMIT match_count;
END;
$$;
```
<!-- /wiki:generated -->

How the pipeline uses these tables: [memory architecture](/memory/architecture.md).
