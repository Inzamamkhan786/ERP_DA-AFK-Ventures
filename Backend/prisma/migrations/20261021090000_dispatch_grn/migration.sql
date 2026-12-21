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

