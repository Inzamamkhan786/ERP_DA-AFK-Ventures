INSERT INTO "po_channels" ("id", "name")
VALUES (gen_random_uuid()::text, 'CocoBlue')
ON CONFLICT ("name") DO UPDATE SET "isActive" = true;

-- Keep historical vendor links intact if this migration runs on a populated database.
UPDATE "po_channels" SET "isActive" = false WHERE "name" <> 'CocoBlue';
DELETE FROM "po_channels" c
WHERE c."name" <> 'CocoBlue'
  AND NOT EXISTS (SELECT 1 FROM "vendors" v WHERE v."poChannelId" = c."id");
