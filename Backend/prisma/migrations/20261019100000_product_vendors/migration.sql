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
