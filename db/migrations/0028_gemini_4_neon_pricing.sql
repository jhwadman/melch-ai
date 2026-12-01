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
