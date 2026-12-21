-- A blank marketplace lets the item use its linked vendors' marketplaces.
ALTER TABLE "products" ADD COLUMN "marketplace" TEXT
    REFERENCES "marketplaces"("name") ON DELETE SET NULL ON UPDATE CASCADE;
