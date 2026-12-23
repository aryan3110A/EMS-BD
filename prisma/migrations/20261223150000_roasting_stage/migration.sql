-- 22.12.26 RF-09: roasting stage on production runs (additive only)
ALTER TABLE "ProductionRun" ADD COLUMN IF NOT EXISTS "roastingInputKg" DOUBLE PRECISION;
ALTER TABLE "ProductionRun" ADD COLUMN IF NOT EXISTS "roastingLossKg" DOUBLE PRECISION;
ALTER TABLE "ProductionRun" ADD COLUMN IF NOT EXISTS "roastingFinalizedAt" TIMESTAMP(3);
