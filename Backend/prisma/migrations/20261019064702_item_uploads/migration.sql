-- AlterTable
ALTER TABLE "products" ADD COLUMN     "uploadId" TEXT;

-- CreateTable
CREATE TABLE "item_uploads" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "isManual" BOOLEAN NOT NULL DEFAULT false,
    "created" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "item_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "products_uploadId_idx" ON "products"("uploadId");

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "item_uploads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_uploads" ADD CONSTRAINT "item_uploads_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
