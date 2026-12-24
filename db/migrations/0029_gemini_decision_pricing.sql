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
