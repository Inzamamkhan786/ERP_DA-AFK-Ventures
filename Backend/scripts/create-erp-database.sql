-- ERP database setup for a fresh local PostgreSQL server.
-- Run with: psql -X -h localhost -p 5432 -U postgres -d postgres -W -f scripts/create-erp-database.sql
-- Creates the erp database, then applies the repository's schema migrations.
-- Requires a login with permission to create databases.
-- This standalone script does not create Prisma migration history.
\set ON_ERROR_STOP on
CREATE DATABASE erp;
\connect erp

BEGIN;
SET LOCAL search_path TO public;

-- Migration: 20261017095004_init
-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'SALES', 'PURCHASE', 'WAREHOUSE', 'ACCOUNTS');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "passwordHash" TEXT NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'SALES',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- Migration: 20261017095033_vendors_products_pos
-- CreateTable
CREATE TABLE "vendors" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "gstin" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "asin" TEXT,
    "masterSku" TEXT,
    "name" TEXT,
    "category" TEXT,
    "mrp" DECIMAL(12,2),
    "vendorRate" DECIMAL(12,2),
    "afkRate" DECIMAL(12,2),
    "vendorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" TEXT NOT NULL,
    "poNo" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "expectedDate" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_lines" (
    "id" TEXT NOT NULL,
    "poId" TEXT NOT NULL,
    "asin" TEXT,
    "sku" TEXT NOT NULL,
    "title" TEXT,
    "hsn" TEXT,
    "qty" INTEGER NOT NULL,
    "unitCost" DECIMAL(12,2) NOT NULL,
    "vendorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "vendors_name_key" ON "vendors"("name");

-- CreateIndex
CREATE UNIQUE INDEX "products_sku_key" ON "products"("sku");

-- CreateIndex
CREATE INDEX "products_asin_idx" ON "products"("asin");

-- CreateIndex
CREATE INDEX "products_vendorId_idx" ON "products"("vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_poNo_key" ON "purchase_orders"("poNo");

-- CreateIndex
CREATE INDEX "purchase_order_lines_poId_idx" ON "purchase_order_lines"("poId");

-- CreateIndex
CREATE INDEX "purchase_order_lines_vendorId_idx" ON "purchase_order_lines"("vendorId");

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_poId_fkey" FOREIGN KEY ("poId") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Migration: 20261019062252_vendor_details_lookups
-- AlterTable
ALTER TABLE "vendors" ADD COLUMN     "categoryId" TEXT,
ADD COLUMN     "gstPercent" DECIMAL(5,2),
ADD COLUMN     "marketplaceId" TEXT,
ADD COLUMN     "poChannelId" TEXT,
ADD COLUMN     "warehouseName" TEXT;

-- CreateTable
CREATE TABLE "categories" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketplaces" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketplaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "po_channels" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "po_channels_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "categories_name_key" ON "categories"("name");

-- CreateIndex
CREATE UNIQUE INDEX "marketplaces_name_key" ON "marketplaces"("name");

-- CreateIndex
CREATE UNIQUE INDEX "po_channels_name_key" ON "po_channels"("name");

-- CreateIndex
CREATE INDEX "vendors_categoryId_idx" ON "vendors"("categoryId");

-- CreateIndex
CREATE INDEX "vendors_marketplaceId_idx" ON "vendors"("marketplaceId");

-- CreateIndex
CREATE INDEX "vendors_poChannelId_idx" ON "vendors"("poChannelId");

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_marketplaceId_fkey" FOREIGN KEY ("marketplaceId") REFERENCES "marketplaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_poChannelId_fkey" FOREIGN KEY ("poChannelId") REFERENCES "po_channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Migration: 20261019063707_item_inventory
-- AlterTable
ALTER TABLE "products" ADD COLUMN     "inventory" INTEGER NOT NULL DEFAULT 0;

-- Migration: 20261019064702_item_uploads
-- AlterTable
ALTER TABLE "products" ADD COLUMN     "uploadId" TEXT;

-- CreateTable
CREATE TABLE "item_uploads" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "isManual" BOOLEAN NOT NULL DEFAULT false,
    "created" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "item_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "products_uploadId_idx" ON "products"("uploadId");

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "item_uploads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_uploads" ADD CONSTRAINT "item_uploads_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Migration: 20261019064921_item_style_id
-- AlterTable
ALTER TABLE "products" ADD COLUMN     "styleId" TEXT;

-- Migration: 20261019100000_product_vendors
-- CreateTable
CREATE TABLE "product_vendors" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "whRate" DECIMAL(12,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_vendors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "product_vendors_vendorId_idx" ON "product_vendors"("vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "product_vendors_productId_vendorId_key" ON "product_vendors"("productId", "vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "product_vendors_productId_position_key" ON "product_vendors"("productId", "position");

-- AddForeignKey
ALTER TABLE "product_vendors" ADD CONSTRAINT "product_vendors_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_vendors" ADD CONSTRAINT "product_vendors_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Carry each item's existing vendor and Wh TP over as its first (default) vendor
INSERT INTO "product_vendors" ("id", "productId", "vendorId", "position", "whRate")
SELECT gen_random_uuid()::text, "id", "vendorId", 1, "vendorRate" FROM "products" WHERE "vendorId" IS NOT NULL;

-- DropForeignKey
ALTER TABLE "products" DROP CONSTRAINT "products_vendorId_fkey";

-- DropIndex
DROP INDEX "products_vendorId_idx";

-- AlterTable
ALTER TABLE "products" DROP COLUMN "vendorId",
DROP COLUMN "vendorRate";

-- Migration: 20261019110000_vendor_stock_allocations
-- DropForeignKey
ALTER TABLE "purchase_order_lines" DROP CONSTRAINT "purchase_order_lines_vendorId_fkey";

-- DropIndex
DROP INDEX "purchase_order_lines_vendorId_idx";

-- AlterTable
ALTER TABLE "product_vendors" ADD COLUMN     "inventory" INTEGER NOT NULL DEFAULT 0;

-- Carry each item's stock over to its first vendor
UPDATE "product_vendors" pv SET "inventory" = p."inventory" FROM "products" p WHERE pv."productId" = p."id" AND pv."position" = 1;

-- AlterTable
ALTER TABLE "products" DROP COLUMN "inventory";

-- AlterTable
ALTER TABLE "purchase_order_lines" DROP COLUMN "vendorId";

-- CreateTable
CREATE TABLE "purchase_order_allocations" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "whRate" DECIMAL(12,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_order_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "purchase_order_allocations_lineId_idx" ON "purchase_order_allocations"("lineId");

-- CreateIndex
CREATE INDEX "purchase_order_allocations_vendorId_idx" ON "purchase_order_allocations"("vendorId");

-- AddForeignKey
ALTER TABLE "purchase_order_allocations" ADD CONSTRAINT "purchase_order_allocations_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "purchase_order_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_allocations" ADD CONSTRAINT "purchase_order_allocations_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Migration: 20261019120000_po_expected_date_type
-- expectedDate was free text; make it a real date, keeping values that are already yyyy-mm-dd and dropping the rest
ALTER TABLE "purchase_orders"
  ALTER COLUMN "expectedDate" TYPE DATE
  USING (CASE WHEN "expectedDate" ~ '^\d{4}-\d{2}-\d{2}' THEN LEFT("expectedDate", 10)::date ELSE NULL END);

-- Migration: 20261019130000_vendor_unique_gstin_phone
-- CreateIndex
CREATE UNIQUE INDEX "vendors_phone_key" ON "vendors"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "vendors_gstin_key" ON "vendors"("gstin");

-- Migration: 20261019150000_vendor_password_view


-- Migration: 20261019150000_vendor_stock_portal
ALTER TYPE "Role" ADD VALUE 'VENDOR';

ALTER TABLE "users" ADD COLUMN "vendorId" TEXT;
CREATE INDEX "users_vendorId_idx" ON "users"("vendorId");
ALTER TABLE "users" ADD CONSTRAINT "users_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "product_vendors" ADD COLUMN "stockReportedAt" TIMESTAMP(3);
ALTER TABLE "purchase_order_lines" ADD COLUMN "productId" TEXT;

-- The vendorId column must exist before this index can be created.
-- Migration: 20261019140000_user_vendor_unique
-- CreateIndex
CREATE UNIQUE INDEX "users_vendorId_key" ON "users"("vendorId");

-- Migration: 20261019160000_vendor_plain_password
-- AlterTable
ALTER TABLE "users" ADD COLUMN     "password" TEXT,
ALTER COLUMN "passwordHash" DROP NOT NULL;

-- Migration: 20261019170000_sales_order_line_columns
-- AlterTable
ALTER TABLE "purchase_order_lines" ADD COLUMN     "acceptedQty" INTEGER,
ADD COLUMN     "asnQty" INTEGER,
ADD COLUMN     "expectedDate" DATE,
ADD COLUMN     "externalIdType" TEXT,
ADD COLUMN     "modelNumber" TEXT,
ADD COLUMN     "outstandingQty" INTEGER,
ADD COLUMN     "receivedQty" INTEGER,
ADD COLUMN     "windowType" TEXT;

-- Migration: 20261020100000_vendor_pos
-- CreateTable
CREATE TABLE "vendor_pos" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "salesOrderId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_pos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "vendor_pos_seq_key" ON "vendor_pos"("seq");

-- CreateIndex
CREATE INDEX "vendor_pos_vendorId_idx" ON "vendor_pos"("vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_pos_salesOrderId_vendorId_key" ON "vendor_pos"("salesOrderId", "vendorId");

-- AddForeignKey
ALTER TABLE "vendor_pos" ADD CONSTRAINT "vendor_pos_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_pos" ADD CONSTRAINT "vendor_pos_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Create the POs for sales orders that were already split: one per sales order and vendor, numbered in the order they were first allocated
INSERT INTO "vendor_pos" ("id", "salesOrderId", "vendorId")
SELECT gen_random_uuid()::text, l."poId", a."vendorId"
FROM "purchase_order_allocations" a
JOIN "purchase_order_lines" l ON l."id" = a."lineId"
GROUP BY l."poId", a."vendorId"
ORDER BY MIN(a."createdAt"), a."vendorId";

-- Migration: 20261020110000_vendor_po_status
-- CreateEnum
CREATE TYPE "VendorPoStatus" AS ENUM ('DRAFT', 'RAISED', 'ACCEPTED');

-- AlterTable
ALTER TABLE "vendor_pos" ADD COLUMN     "acceptedAt" TIMESTAMP(3),
ADD COLUMN     "acceptedById" TEXT,
ADD COLUMN     "raisedAt" TIMESTAMP(3),
ADD COLUMN     "status" "VendorPoStatus" NOT NULL DEFAULT 'DRAFT';

-- Migration: 20261020120000_vendor_po_snapshot
-- AlterTable
ALTER TABLE "vendor_pos" ADD COLUMN     "vendorSnapshot" JSONB;

-- Migration: 20261020130000_sales_order_confirmation
-- CreateEnum
CREATE TYPE "SalesOrderStatus" AS ENUM ('UNCONFIRMED', 'CONFIRMED');

-- AlterTable
ALTER TABLE "purchase_orders" ADD COLUMN     "confirmedAt" TIMESTAMP(3),
ADD COLUMN     "confirmedById" TEXT,
ADD COLUMN     "status" "SalesOrderStatus" NOT NULL DEFAULT 'UNCONFIRMED';


-- Sales orders that already have purchase orders were effectively confirmed
UPDATE "purchase_orders" SET "status" = 'CONFIRMED', "confirmedAt" = "createdAt"
WHERE "id" IN (SELECT DISTINCT "salesOrderId" FROM "vendor_pos");

-- Migration: 20261020140000_vendor_po_number
ALTER TABLE "vendor_pos" ADD COLUMN "number" TEXT;

UPDATE "vendor_pos" v SET "number" = 'PO-' || p."poNo" || '-' || lpad(n.rn::text, 3, '0')
FROM "purchase_orders" p,
     (SELECT id, row_number() OVER (PARTITION BY "salesOrderId" ORDER BY seq) AS rn FROM "vendor_pos") n
WHERE v."salesOrderId" = p.id AND n.id = v.id;

ALTER TABLE "vendor_pos" ALTER COLUMN "number" SET NOT NULL;
CREATE UNIQUE INDEX "vendor_pos_number_key" ON "vendor_pos"("number");

-- Migration: 20261021090000_dispatch_grn
-- CreateEnum
CREATE TYPE "DispatchStatus" AS ENUM ('IN_TRANSIT', 'RECEIVED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "VendorPoStatus" ADD VALUE 'PART_RECEIVED';
ALTER TYPE "VendorPoStatus" ADD VALUE 'RECEIVED';

-- CreateTable
CREATE TABLE "dispatches" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "vendorPoId" TEXT NOT NULL,
    "status" "DispatchStatus" NOT NULL DEFAULT 'IN_TRANSIT',
    "challanNo" TEXT,
    "vehicleNo" TEXT,
    "note" TEXT,
    "dispatchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dispatches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatch_lines" (
    "id" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "allocationId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,

    CONSTRAINT "dispatch_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grns" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "note" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,

    CONSTRAINT "grns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grn_lines" (
    "id" TEXT NOT NULL,
    "grnId" TEXT NOT NULL,
    "allocationId" TEXT NOT NULL,
    "receivedQty" INTEGER NOT NULL,

    CONSTRAINT "grn_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dispatches_seq_key" ON "dispatches"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "dispatches_number_key" ON "dispatches"("number");

-- CreateIndex
CREATE INDEX "dispatches_vendorPoId_idx" ON "dispatches"("vendorPoId");

-- CreateIndex
CREATE INDEX "dispatch_lines_allocationId_idx" ON "dispatch_lines"("allocationId");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_lines_dispatchId_allocationId_key" ON "dispatch_lines"("dispatchId", "allocationId");

-- CreateIndex
CREATE UNIQUE INDEX "grns_seq_key" ON "grns"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "grns_number_key" ON "grns"("number");

-- CreateIndex
CREATE UNIQUE INDEX "grns_dispatchId_key" ON "grns"("dispatchId");

-- CreateIndex
CREATE INDEX "grn_lines_allocationId_idx" ON "grn_lines"("allocationId");

-- CreateIndex
CREATE UNIQUE INDEX "grn_lines_grnId_allocationId_key" ON "grn_lines"("grnId", "allocationId");

-- AddForeignKey
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_vendorPoId_fkey" FOREIGN KEY ("vendorPoId") REFERENCES "vendor_pos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_lines" ADD CONSTRAINT "dispatch_lines_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "dispatches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_lines" ADD CONSTRAINT "dispatch_lines_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "purchase_order_allocations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grns" ADD CONSTRAINT "grns_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "dispatches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_grnId_fkey" FOREIGN KEY ("grnId") REFERENCES "grns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "purchase_order_allocations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Migration: 20261021120000_user_hidden_nav
-- AlterTable
ALTER TABLE "users" ADD COLUMN     "hiddenNav" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Migration: 20261021130000_vendor_tat
-- AlterTable
ALTER TABLE "vendors" ADD COLUMN     "tatDays" INTEGER;

-- Migration: 20261215090000_item_master_options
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
VALUES (gen_random_uuid()::text, 'CocoBlue');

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

ALTER TABLE "products" ADD COLUMN "marketplace" TEXT
    REFERENCES "marketplaces"("name") ON DELETE SET NULL ON UPDATE CASCADE;

-- Protect order history even if an order is imported while an item is being deleted.
CREATE INDEX "purchase_order_lines_productId_idx" ON "purchase_order_lines"("productId");
CREATE INDEX "purchase_order_allocations_productId_idx" ON "purchase_order_allocations"("productId");

ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_order_allocations" ADD CONSTRAINT "purchase_order_allocations_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
