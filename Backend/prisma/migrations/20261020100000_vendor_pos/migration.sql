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
