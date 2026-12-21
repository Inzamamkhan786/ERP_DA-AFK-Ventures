CREATE TYPE "SegregationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'PARTIAL', 'REJECTED');

CREATE TABLE "segregation_requests" (
  "id" TEXT NOT NULL,
  "salesOrderId" TEXT NOT NULL,
  "lineId" TEXT NOT NULL,
  "vendorId" TEXT NOT NULL,
  "requestedQty" INTEGER NOT NULL,
  "acceptedQty" INTEGER,
  "status" "SegregationStatus" NOT NULL DEFAULT 'PENDING',
  "reason" TEXT,
  "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "respondedAt" TIMESTAMP(3),
  "respondedById" TEXT,
  CONSTRAINT "segregation_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "segregation_requests_salesOrderId_status_idx" ON "segregation_requests"("salesOrderId", "status");
CREATE INDEX "segregation_requests_vendorId_status_idx" ON "segregation_requests"("vendorId", "status");
ALTER TABLE "segregation_requests" ADD CONSTRAINT "segregation_requests_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "segregation_requests" ADD CONSTRAINT "segregation_requests_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "purchase_order_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "segregation_requests" ADD CONSTRAINT "segregation_requests_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "admin_notifications" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "salesOrderId" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt" TIMESTAMP(3),
  CONSTRAINT "admin_notifications_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "admin_notifications_userId_readAt_createdAt_idx" ON "admin_notifications"("userId", "readAt", "createdAt");
ALTER TABLE "admin_notifications" ADD CONSTRAINT "admin_notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
