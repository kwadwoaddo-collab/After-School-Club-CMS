-- Centre soft-archive. ADDITIVE ONLY: three nullable columns, no default, no backfill, no data rewrite.
-- Existing centres stay active (archived_at IS NULL). No FK, no cascade, no invoice/payment is touched.
--
-- Apply explicitly before deploying code; see docs/operations/centre-archive.md.
-- Rollback: restore intended centres, revert application code, leave additive columns in place.


ALTER TABLE "centres" ADD COLUMN IF NOT EXISTS "archived_at" timestamp with time zone;
ALTER TABLE "centres" ADD COLUMN IF NOT EXISTS "archived_by" uuid;
ALTER TABLE "centres" ADD COLUMN IF NOT EXISTS "archive_reason" varchar(500);
