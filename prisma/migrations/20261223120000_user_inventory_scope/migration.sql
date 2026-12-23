-- 22.12.26 RF-01/02: plant-wise inventory scope (additive only)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "inventoryScope" TEXT NOT NULL DEFAULT 'ALL';
