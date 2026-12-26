-- Self-Shipped Direct Fulfilment: vendor manifest uploads, invoice upload, seal/sign, and invoice trace number.
ALTER TABLE "df_challans" ADD COLUMN "model" TEXT NOT NULL DEFAULT 'SELF_SHIPPED';
ALTER TABLE "df_challans" ADD COLUMN "invoiceTraceNumber" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "uploadedInvoiceFileName" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "uploadedInvoiceStoredName" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "uploadedInvoiceMimeType" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "uploadedInvoiceAt" TIMESTAMP(3);
ALTER TABLE "df_challans" ADD COLUMN "sealFileName" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "sealStoredName" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "sealMimeType" TEXT;
ALTER TABLE "df_challans" ADD COLUMN "sealUploadedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "df_challans_invoiceTraceNumber_key" ON "df_challans"("invoiceTraceNumber");

CREATE TABLE "df_manifest_uploads" (
    "id" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sheetName" TEXT NOT NULL,
    "imported" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "df_manifest_uploads_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "df_manifest_uploads_vendorId_idx" ON "df_manifest_uploads"("vendorId");

CREATE TABLE "df_manifest_lines" (
    "id" TEXT NOT NULL,
    "uploadId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "orderDate" DATE,
    "orderId" TEXT NOT NULL,
    "asin" TEXT,
    "sku" TEXT NOT NULL,
    "masterSku" TEXT,
    "category" TEXT,
    "qty" INTEGER NOT NULL,
    "trackingId" TEXT,
    "productId" TEXT,
    "rate" DECIMAL(12,2),
    "sourceKey" TEXT NOT NULL,
    "challanId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "df_manifest_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "df_manifest_lines_vendorId_sourceKey_key" ON "df_manifest_lines"("vendorId", "sourceKey");
CREATE INDEX "df_manifest_lines_uploadId_idx" ON "df_manifest_lines"("uploadId");
CREATE INDEX "df_manifest_lines_vendorId_challanId_idx" ON "df_manifest_lines"("vendorId", "challanId");
CREATE INDEX "df_manifest_lines_challanId_idx" ON "df_manifest_lines"("challanId");

ALTER TABLE "df_manifest_uploads" ADD CONSTRAINT "df_manifest_uploads_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "df_manifest_lines" ADD CONSTRAINT "df_manifest_lines_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "df_manifest_uploads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "df_manifest_lines" ADD CONSTRAINT "df_manifest_lines_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "df_manifest_lines" ADD CONSTRAINT "df_manifest_lines_challanId_fkey" FOREIGN KEY ("challanId") REFERENCES "df_challans"("id") ON DELETE SET NULL ON UPDATE CASCADE;
