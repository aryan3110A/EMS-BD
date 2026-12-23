-- 22.12.26 RF-05/06: transfer bag count and dispatcher (additive only)
ALTER TABLE "PlantTransfer" ADD COLUMN IF NOT EXISTS "numberOfBags" INTEGER;
ALTER TABLE "PlantTransfer" ADD COLUMN IF NOT EXISTS "dispatchedById" TEXT;
DO $$ BEGIN
  ALTER TABLE "PlantTransfer" ADD CONSTRAINT "PlantTransfer_dispatchedById_fkey"
    FOREIGN KEY ("dispatchedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
