-- AlterTable
ALTER TABLE "purchase_order_lines" ADD COLUMN     "acceptedQty" INTEGER,
ADD COLUMN     "asnQty" INTEGER,
ADD COLUMN     "expectedDate" DATE,
ADD COLUMN     "externalIdType" TEXT,
ADD COLUMN     "modelNumber" TEXT,
ADD COLUMN     "outstandingQty" INTEGER,
ADD COLUMN     "receivedQty" INTEGER,
ADD COLUMN     "windowType" TEXT;

