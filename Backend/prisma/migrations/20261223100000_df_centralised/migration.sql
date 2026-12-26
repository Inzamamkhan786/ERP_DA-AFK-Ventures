-- Centralised Direct Fulfilment: AFK upload, vendor assignment and acceptance, warehouse receipt.
ALTER TABLE "df_challans" ADD COLUMN "receivedAt" TIMESTAMP(3);
ALTER TABLE "df_challans" ADD COLUMN "receivedById" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "shippedAt" TIMESTAMP(3);
ALTER TABLE "df_challan_lines" ADD COLUMN "receivedQty" INTEGER;

CREATE TABLE "df_central_uploads" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sheetName" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "df_central_uploads_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "df_central_lines" (
    "id" TEXT NOT NULL,
    "uploadId" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "orderDate" DATE,
    "orderId" TEXT NOT NULL,
    "asin" TEXT,
    "sku" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "trackingId" TEXT,
    "productId" TEXT,
    "sourceKey" TEXT NOT NULL,
    CONSTRAINT "df_central_lines_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "df_central_assignments" (
    "id" TEXT NOT NULL,
    "uploadId" TEXT NOT NULL,
    "vendorId" TEXT,
    "productId" TEXT,
    "sku" TEXT NOT NULL,
    "asin" TEXT,
    "qty" INTEGER NOT NULL,
    "rate" DECIMAL(12,2),
    "status" TEXT NOT NULL,
    "note" TEXT,
    "declinedVendorIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "challanId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "df_central_assignments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "df_central_lines_sourceKey_key" ON "df_central_lines"("sourceKey");
CREATE INDEX "df_central_lines_uploadId_idx" ON "df_central_lines"("uploadId");
CREATE INDEX "df_central_assignments_uploadId_idx" ON "df_central_assignments"("uploadId");
CREATE INDEX "df_central_assignments_vendorId_status_idx" ON "df_central_assignments"("vendorId", "status");
CREATE INDEX "df_central_assignments_challanId_idx" ON "df_central_assignments"("challanId");

ALTER TABLE "df_central_lines" ADD CONSTRAINT "df_central_lines_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "df_central_uploads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "df_central_assignments" ADD CONSTRAINT "df_central_assignments_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "df_central_uploads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "df_central_assignments" ADD CONSTRAINT "df_central_assignments_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "df_central_assignments" ADD CONSTRAINT "df_central_assignments_challanId_fkey" FOREIGN KEY ("challanId") REFERENCES "df_challans"("id") ON DELETE SET NULL ON UPDATE CASCADE;
