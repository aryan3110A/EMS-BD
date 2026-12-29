-- Stage 2 (Sortex) wastage list: client's names, in the client's order.
-- Existing rows are renamed in place (same id/code), so past entries and wastage stock keep their quantities.
UPDATE "WastageType" AS w
SET "nameEn" = v.name, "sortOrder" = v.sort, "updatedAt" = CURRENT_TIMESTAMP
FROM (VALUES
  ('HUL-REJ1',     'Rejection 1', 1),
  ('HUL-REJ2',     'Rejection 2', 2),
  ('HUL-UDTU',     'Udelu',       3),
  ('HUL-MATI',     'Barik',       4),
  ('HUL-POWDER',   'Powder',      5),
  ('HUL-PATHTHAR', 'Paathar Maal', 6),
  ('HUL-KODI',     'Jado Maal',   7),
  ('HUL-NADI',     'Fotri',       8)
) AS v(code, name, sort)
WHERE w."code" = v.code;

-- Three new types. HUL-MAATI (Maati) is separate from HUL-MATI, which has been "Barik" since 2026-11-22.
INSERT INTO "WastageType" ("id", "code", "stage", "nameEn", "sortOrder", "isActive", "createdAt", "updatedAt")
VALUES
  ('wt-hul-galo',  'HUL-GALO',  'HULLING', 'Galo Maal', 9,  true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('wt-hul-bhusi', 'HUL-BHUSI', 'HULLING', 'Bhusi',     10, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('wt-hul-maati', 'HUL-MAATI', 'HULLING', 'Maati',     11, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
