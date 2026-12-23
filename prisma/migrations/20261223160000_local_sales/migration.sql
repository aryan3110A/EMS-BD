-- 22.12.26 RF-07/08: Local Sales (additive only)
CREATE TABLE IF NOT EXISTS "LocalSale" (
    "id" TEXT NOT NULL,
    "saleNumber" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "stockCategory" TEXT NOT NULL,
    "processedLotId" TEXT,
    "inwardId" TEXT,
    "lotReference" TEXT NOT NULL,
    "quantityKg" DOUBLE PRECISION NOT NULL,
    "inputQuantity" DOUBLE PRECISION NOT NULL,
    "inputUnit" TEXT NOT NULL DEFAULT 'KG',
    "numberOfBags" INTEGER NOT NULL,
    "partyName" TEXT NOT NULL,
    "remarks" TEXT,
    "soldById" TEXT NOT NULL,
    "soldAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LocalSale_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "LocalSale_saleNumber_key" ON "LocalSale"("saleNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "LocalSale_idempotencyKey_key" ON "LocalSale"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "LocalSale_locationId_soldAt_idx" ON "LocalSale"("locationId", "soldAt");
CREATE INDEX IF NOT EXISTS "LocalSale_productId_idx" ON "LocalSale"("productId");
CREATE INDEX IF NOT EXISTS "LocalSale_soldAt_idx" ON "LocalSale"("soldAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LocalSale_productId_fkey') THEN
    ALTER TABLE "LocalSale" ADD CONSTRAINT "LocalSale_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LocalSale_locationId_fkey') THEN
    ALTER TABLE "LocalSale" ADD CONSTRAINT "LocalSale_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "InventoryLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LocalSale_processedLotId_fkey') THEN
    ALTER TABLE "LocalSale" ADD CONSTRAINT "LocalSale_processedLotId_fkey" FOREIGN KEY ("processedLotId") REFERENCES "ProcessedOutputLot"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LocalSale_inwardId_fkey') THEN
    ALTER TABLE "LocalSale" ADD CONSTRAINT "LocalSale_inwardId_fkey" FOREIGN KEY ("inwardId") REFERENCES "RawMaterialInward"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LocalSale_soldById_fkey') THEN
    ALTER TABLE "LocalSale" ADD CONSTRAINT "LocalSale_soldById_fkey" FOREIGN KEY ("soldById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
