-- CreateEnum
CREATE TYPE "VendorPoStatus" AS ENUM ('DRAFT', 'RAISED', 'ACCEPTED');

-- AlterTable
ALTER TABLE "vendor_pos" ADD COLUMN     "acceptedAt" TIMESTAMP(3),
ADD COLUMN     "acceptedById" TEXT,
ADD COLUMN     "raisedAt" TIMESTAMP(3),
ADD COLUMN     "status" "VendorPoStatus" NOT NULL DEFAULT 'DRAFT';

