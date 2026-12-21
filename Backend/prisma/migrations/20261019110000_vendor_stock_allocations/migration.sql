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

