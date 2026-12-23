-- 22.12.26 RF-10: roasted finished products (idempotent, additive only)
INSERT INTO "Product" ("id","code","name","category","standardContainerMt","defaultUnit","allowsFullProcess","allowsSortex","samplingNormallyApplicable","isActive","createdAt","updatedAt")
SELECT 'c'||substr(md5(v.code||random()::text),1,24), v.code, v.name, 'SESAME', 28, 'KG', false, false, v.sampling, true, now(), now()
FROM (VALUES
  ('RNSS','Roasted Natural Sesame Seeds', false),
  ('RHSS','Roasted Hulled Sesame Seeds', true)
) AS v(code,name,sampling)
WHERE NOT EXISTS (SELECT 1 FROM "Product" p WHERE p."code" = v.code);

INSERT INTO "ProductVariant" ("id","productId","code","name","processingType","isActive","createdAt","updatedAt")
SELECT 'c'||substr(md5(p.id||'v'),1,24), p.id, 'NORMAL', 'Normal', 'Normal', true, now(), now()
FROM "Product" p WHERE p."code" IN ('RNSS','RHSS')
AND NOT EXISTS (SELECT 1 FROM "ProductVariant" v WHERE v."productId"=p.id AND v."code"='NORMAL');
