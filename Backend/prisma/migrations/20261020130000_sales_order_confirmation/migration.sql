-- CreateEnum
CREATE TYPE "SalesOrderStatus" AS ENUM ('UNCONFIRMED', 'CONFIRMED');

-- AlterTable
ALTER TABLE "purchase_orders" ADD COLUMN     "confirmedAt" TIMESTAMP(3),
ADD COLUMN     "confirmedById" TEXT,
ADD COLUMN     "status" "SalesOrderStatus" NOT NULL DEFAULT 'UNCONFIRMED';


-- Sales orders that already have purchase orders were effectively confirmed
UPDATE "purchase_orders" SET "status" = 'CONFIRMED', "confirmedAt" = "createdAt"
WHERE "id" IN (SELECT DISTINCT "salesOrderId" FROM "vendor_pos");
