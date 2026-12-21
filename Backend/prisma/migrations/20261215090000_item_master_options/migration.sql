-- Add optional item attributes and preserve existing category values.
INSERT INTO "categories" ("id", "name")
SELECT gen_random_uuid()::text, c FROM (SELECT DISTINCT "category" AS c FROM "products" WHERE "category" IS NOT NULL) existing
ON CONFLICT ("name") DO NOTHING;

ALTER TABLE "products" ADD CONSTRAINT "products_category_fkey" FOREIGN KEY ("category") REFERENCES "categories"("name") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "sizes" (
    "id" TEXT PRIMARY KEY,
    "name" TEXT NOT NULL UNIQUE,
    "isActive" BOOLEAN NOT NULL DEFAULT true
);
ALTER TABLE "products" ADD COLUMN "size" TEXT REFERENCES "sizes"("name") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "colours" (
    "id" TEXT PRIMARY KEY,
    "name" TEXT NOT NULL UNIQUE,
    "isActive" BOOLEAN NOT NULL DEFAULT true
);
ALTER TABLE "products" ADD COLUMN "colour" TEXT REFERENCES "colours"("name") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "fabrics" (
    "id" TEXT PRIMARY KEY,
    "name" TEXT NOT NULL UNIQUE,
    "isActive" BOOLEAN NOT NULL DEFAULT true
);
ALTER TABLE "products" ADD COLUMN "fabric" TEXT REFERENCES "fabrics"("name") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "units" (
    "id" TEXT PRIMARY KEY,
    "name" TEXT NOT NULL UNIQUE,
    "isActive" BOOLEAN NOT NULL DEFAULT true
);
ALTER TABLE "products" ADD COLUMN "unit" TEXT REFERENCES "units"("name") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "brands" (
    "id" TEXT PRIMARY KEY,
    "name" TEXT NOT NULL UNIQUE,
    "isActive" BOOLEAN NOT NULL DEFAULT true
);
ALTER TABLE "products" ADD COLUMN "brand" TEXT REFERENCES "brands"("name") ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "categories" ("id", "name")
SELECT gen_random_uuid()::text, value FROM unnest(ARRAY['Western', 'Ethnic wear', 'Kurtis', 'Kurta sets', 'Sarees', 'Dresses', 'Tops', 'Shirts', 'T-shirts', 'Bottom wear', 'Co-ords', 'Kidswear', 'Accessories']) AS value
WHERE NOT EXISTS (SELECT 1 FROM "categories" WHERE lower("name") = lower(value));

INSERT INTO "marketplaces" ("id", "name")
SELECT gen_random_uuid()::text, value FROM unnest(ARRAY['Amazon', 'Flipkart', 'Myntra', 'AJIO', 'Meesho', 'Nykaa Fashion', 'Tata CLiQ', 'Own website', 'Offline retail']) AS value
WHERE NOT EXISTS (SELECT 1 FROM "marketplaces" WHERE lower("name") = lower(value));

INSERT INTO "po_channels" ("id", "name")
SELECT gen_random_uuid()::text, value FROM unnest(ARRAY['Email', 'WhatsApp', 'Vendor portal', 'Phone', 'SMS', 'EDI']) AS value
WHERE NOT EXISTS (SELECT 1 FROM "po_channels" WHERE lower("name") = lower(value));

INSERT INTO "sizes" ("id", "name")
SELECT gen_random_uuid()::text, value FROM unnest(ARRAY['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL', 'Free Size']) AS value
WHERE NOT EXISTS (SELECT 1 FROM "sizes" WHERE lower("name") = lower(value));

INSERT INTO "colours" ("id", "name")
SELECT gen_random_uuid()::text, value FROM unnest(ARRAY['Black', 'White', 'Red', 'Blue', 'Navy Blue', 'Green', 'Yellow', 'Orange', 'Pink', 'Purple', 'Beige', 'Grey', 'Brown', 'Maroon', 'Multicolour']) AS value
WHERE NOT EXISTS (SELECT 1 FROM "colours" WHERE lower("name") = lower(value));

INSERT INTO "fabrics" ("id", "name")
SELECT gen_random_uuid()::text, value FROM unnest(ARRAY['Cotton', 'Rayon', 'Silk', 'Linen', 'Polyester', 'Denim', 'Georgette', 'Chiffon', 'Viscose', 'Crepe', 'Wool']) AS value
WHERE NOT EXISTS (SELECT 1 FROM "fabrics" WHERE lower("name") = lower(value));

INSERT INTO "units" ("id", "name")
SELECT gen_random_uuid()::text, value FROM unnest(ARRAY['Piece', 'Pair', 'Set', 'Pack', 'Box', 'Dozen', 'Metre', 'Kilogram']) AS value
WHERE NOT EXISTS (SELECT 1 FROM "units" WHERE lower("name") = lower(value));

