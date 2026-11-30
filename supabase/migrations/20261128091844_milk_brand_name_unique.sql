-- milk_brands.brand_name: UNIQUE (audit 2026-11-28 — AI-S 2.4).
--
-- Duplicate brand names were only blocked client-side (validation/
-- brand.js#findDuplicateBrand). Two tabs, or a stale Brands list, could
-- therefore create "Amul" twice: the brand list then shows two identical
-- rows, brand×type stock splits between them, and pricing resolution picks
-- one arbitrarily. save_brand_rpc upserts name-authored inserts, so the
-- constraint is the only place this can be guaranteed.
--
-- ⚠️ This migration FAILS LOUDLY if the table already contains duplicates
-- (by design — the operator must resolve them before the constraint exists).
-- To find them: SELECT brand_name, count(*) FROM milk_brands
--   GROUP BY brand_name HAVING count(*) > 1;
ALTER TABLE "public"."milk_brands"
  ADD CONSTRAINT "milk_brands_brand_name_key" UNIQUE ("brand_name");