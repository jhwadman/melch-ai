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
