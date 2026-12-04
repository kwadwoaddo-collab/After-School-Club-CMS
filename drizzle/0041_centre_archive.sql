-- Centre soft-archive. ADDITIVE ONLY: three nullable columns, no default, no backfill, no data rewrite.
-- Existing centres stay active (archived_at IS NULL). No FK, no cascade, no invoice/payment is touched.
--
-- ROLLBACK (safe: only drops columns created below; restore archived centres first if you need them visible):
--   ALTER TABLE "centres" DROP COLUMN IF EXISTS "archive_reason";
--   ALTER TABLE "centres" DROP COLUMN IF EXISTS "archived_by";
--   ALTER TABLE "centres" DROP COLUMN IF EXISTS "archived_at";

ALTER TABLE "centres" ADD COLUMN IF NOT EXISTS "archived_at" timestamp with time zone;
ALTER TABLE "centres" ADD COLUMN IF NOT EXISTS "archived_by" uuid;
ALTER TABLE "centres" ADD COLUMN IF NOT EXISTS "archive_reason" varchar(500);
