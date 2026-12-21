ALTER TYPE "Role" ADD VALUE 'VENDOR';

ALTER TABLE "users" ADD COLUMN "vendorId" TEXT;
CREATE INDEX "users_vendorId_idx" ON "users"("vendorId");
ALTER TABLE "users" ADD CONSTRAINT "users_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "product_vendors" ADD COLUMN "stockReportedAt" TIMESTAMP(3);
ALTER TABLE "purchase_order_lines" ADD COLUMN "productId" TEXT;
