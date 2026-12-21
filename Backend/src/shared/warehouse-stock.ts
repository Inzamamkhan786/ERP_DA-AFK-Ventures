import type { Prisma } from '../generated/prisma/client.js';

/** Add units received at the DA AFK main warehouse (GRN). */
export async function addWarehouseStock(
  tx: Prisma.TransactionClient,
  productId: string,
  qty: number,
) {
  if (qty <= 0) return;
  await tx.product.update({
    where: { id: productId },
    data: { warehouseQty: { increment: qty } },
  });
}

/**
 * On first PPO share for a line: take what we can from AFK warehouse stock for Cocoblue,
 * so vendors are only asked for the remainder.
 */
export async function reserveWarehouseForLine(
  tx: Prisma.TransactionClient,
  lineId: string,
): Promise<number> {
  const line = await tx.purchaseOrderLine.findUniqueOrThrow({
    where: { id: lineId },
    select: { id: true, qty: true, productId: true, warehouseReservedQty: true },
  });
  if (!line.productId || line.warehouseReservedQty > 0) return line.warehouseReservedQty;

  const product = await tx.product.findUniqueOrThrow({
    where: { id: line.productId },
    select: { warehouseQty: true },
  });
  const take = Math.min(line.qty, Math.max(0, product.warehouseQty));
  if (take <= 0) return 0;

  await tx.product.update({
    where: { id: line.productId },
    data: { warehouseQty: { decrement: take } },
  });
  await tx.purchaseOrderLine.update({
    where: { id: lineId },
    data: { warehouseReservedQty: take },
  });
  return take;
}

/** Put reserved warehouse units back when an unconfirmed sales order is deleted. */
export async function releaseWarehouseForOrder(
  tx: Prisma.TransactionClient,
  salesOrderId: string,
) {
  const lines = await tx.purchaseOrderLine.findMany({
    where: { poId: salesOrderId, warehouseReservedQty: { gt: 0 }, productId: { not: null } },
    select: { id: true, productId: true, warehouseReservedQty: true },
  });
  for (const line of lines) {
    await tx.product.update({
      where: { id: line.productId! },
      data: { warehouseQty: { increment: line.warehouseReservedQty } },
    });
    await tx.purchaseOrderLine.update({
      where: { id: line.id },
      data: { warehouseReservedQty: 0 },
    });
  }
}

/**
 * Consume stock for an outward to Cocoblue.
 * Units already held at segregation (warehouseReservedQty) do not touch free stock again;
 * any extra comes from free warehouseQty.
 */
export async function consumeWarehouseForOutward(
  tx: Prisma.TransactionClient,
  productId: string,
  qty: number,
  warehouseReservedQty: number,
  alreadyOutwarded: number,
) {
  if (qty <= 0) return;
  const heldLeft = Math.max(0, warehouseReservedQty - alreadyOutwarded);
  const fromHold = Math.min(qty, heldLeft);
  const fromFree = qty - fromHold;
  if (fromFree <= 0) return;

  const product = await tx.product.findUniqueOrThrow({
    where: { id: productId },
    select: { warehouseQty: true, sku: true },
  });
  if (product.warehouseQty < fromFree) {
    throw new Error(`Not enough AFK warehouse stock for ${product.sku}: need ${fromFree} free, have ${product.warehouseQty}`);
  }
  await tx.product.update({
    where: { id: productId },
    data: { warehouseQty: { decrement: fromFree } },
  });
}
