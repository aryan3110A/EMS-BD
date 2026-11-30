-- Change request 29.11.26: Ready to Ship workflow, Accounts, Natural Sesame products. Additive only.
ALTER TABLE "User" ADD COLUMN "department" TEXT, ADD COLUMN "productionUnitId" TEXT, ADD COLUMN "lastLoginAt" TIMESTAMP(3);
ALTER TABLE "ContractContainer" ADD COLUMN "loadingDate" TIMESTAMP(3);
ALTER TABLE "SampleRecord" ADD COLUMN "rejectedAt" TIMESTAMP(3), ADD COLUMN "rejectedById" TEXT;
ALTER TABLE "SampleRejectedLot" ADD COLUMN "sourceLots" TEXT;

-- Natural Sesame family (cleaned / sortexed are processed products; Type 2 is a separate product)
INSERT INTO "Product" ("id","code","name","category","standardContainerMt","defaultUnit","allowsFullProcess","allowsSortex","samplingNormallyApplicable","isActive","createdAt","updatedAt")
SELECT 'c'||substr(md5(v.code||random()::text),1,24), v.code, v.name, 'Seeds & Spices', 28, 'KG', true, true, false, true, now(), now()
FROM (VALUES
  ('NSS-CLEANED','Natural Sesame Seeds – Cleaned'),
  ('NSS-SORTEXED','Natural Sesame Seeds – Sortexed'),
  ('NSS2','Natural Sesame Seeds – Type 2'),
  ('NSS2-CLEANED','Natural Sesame Seeds – Type 2 – Cleaned'),
  ('NSS2-SORTEXED','Natural Sesame Seeds – Type 2 – Sortexed')
) AS v(code,name)
WHERE NOT EXISTS (SELECT 1 FROM "Product" p WHERE p."code" = v.code);

INSERT INTO "ProductVariant" ("id","productId","code","name","processingType","isActive","createdAt","updatedAt")
SELECT 'c'||substr(md5(p.id||'v'),1,24), p.id, 'NORMAL', 'Normal', 'Normal', true, now(), now()
FROM "Product" p WHERE p."code" IN ('NSS-CLEANED','NSS-SORTEXED','NSS2','NSS2-CLEANED','NSS2-SORTEXED')
AND NOT EXISTS (SELECT 1 FROM "ProductVariant" v WHERE v."productId"=p.id AND v."code"='NORMAL');
