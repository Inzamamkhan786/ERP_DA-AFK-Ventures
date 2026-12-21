-- Protect order history even if an order is imported while an item is being deleted.
CREATE INDEX "purchase_order_lines_productId_idx" ON "purchase_order_lines"("productId");
CREATE INDEX "purchase_order_allocations_productId_idx" ON "purchase_order_allocations"("productId");

ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_order_allocations" ADD CONSTRAINT "purchase_order_allocations_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
