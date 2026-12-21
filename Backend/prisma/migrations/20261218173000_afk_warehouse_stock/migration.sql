-- AFK main-warehouse free stock per SKU, and per sales-order-line reservation for Cocoblue.
ALTER TABLE "products" ADD COLUMN "warehouseQty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "purchase_order_lines" ADD COLUMN "warehouseReservedQty" INTEGER NOT NULL DEFAULT 0;
