-- Outward GRN: AFK warehouse → Cocoblue against a sales order
CREATE TABLE "outwards" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "salesOrderId" TEXT NOT NULL,
    "challanNo" TEXT,
    "vehicleNo" TEXT,
    "note" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outwards_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "outward_lines" (
    "id" TEXT NOT NULL,
    "outwardId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,

    CONSTRAINT "outward_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "outwards_seq_key" ON "outwards"("seq");
CREATE UNIQUE INDEX "outwards_number_key" ON "outwards"("number");
CREATE INDEX "outwards_salesOrderId_idx" ON "outwards"("salesOrderId");

CREATE UNIQUE INDEX "outward_lines_outwardId_lineId_key" ON "outward_lines"("outwardId", "lineId");
CREATE INDEX "outward_lines_lineId_idx" ON "outward_lines"("lineId");
CREATE INDEX "outward_lines_productId_idx" ON "outward_lines"("productId");

ALTER TABLE "outwards" ADD CONSTRAINT "outwards_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "outward_lines" ADD CONSTRAINT "outward_lines_outwardId_fkey" FOREIGN KEY ("outwardId") REFERENCES "outwards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "outward_lines" ADD CONSTRAINT "outward_lines_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "purchase_order_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "outward_lines" ADD CONSTRAINT "outward_lines_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
