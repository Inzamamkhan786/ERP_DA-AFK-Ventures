import type { Prisma } from '../generated/prisma/client.js';
import { offerFromLink, pickVendor } from './allocation.js';
import { conflict, notFound } from './errors.js';
import { ppoEnabled } from './settings.js';
import { reserveWarehouseForLine } from './warehouse-stock.js';

type Tx = Prisma.TransactionClient;

/** Keep vendor shares within the units still needed after AFK warehouse stock is reserved. */
async function clampAllocations(tx: Tx, lineId: string) {
  const line = await tx.purchaseOrderLine.findUniqueOrThrow({ where: { id: lineId }, include: { allocations: true } });
  let left = Math.max(0, line.qty - line.warehouseReservedQty);
  for (const allocation of line.allocations) {
    if (left <= 0) {
      await tx.purchaseOrderAllocation.delete({ where: { id: allocation.id } });
    } else if (allocation.qty > left) {
      await tx.purchaseOrderAllocation.update({ where: { id: allocation.id }, data: { qty: left } });
      left = 0;
    } else {
      left -= allocation.qty;
    }
  }
}

/**
 * Confirm a covered sales order and create one draft purchase order per assigned vendor.
 * The caller decides whether Pre Purchase Order replies are required.
 */
export async function createPurchaseOrders(tx: Tx, salesOrderId: string, confirmedById: string | null) {
  const done = await tx.purchaseOrder.updateMany({
    where: { id: salesOrderId, status: 'UNCONFIRMED' },
    data: { status: 'CONFIRMED', confirmedAt: new Date(), confirmedById },
  });
  if (!done.count) {
    const order = await tx.purchaseOrder.findUnique({ where: { id: salesOrderId } });
    if (!order) throw notFound('Sales order not found');
    throw conflict('This sales order is already confirmed');
  }

  const so = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: salesOrderId }, select: { poNo: true } });
  const allocations = await tx.purchaseOrderAllocation.findMany({ where: { line: { poId: salesOrderId } } });
  const lines = await tx.purchaseOrderLine.findMany({
    where: { poId: salesOrderId },
    select: { id: true, sku: true, qty: true, warehouseReservedQty: true },
  });
  const short = lines.filter((line) => {
    const allocatedQty = allocations.filter((allocation) => allocation.lineId === line.id).reduce((total, allocation) => total + allocation.qty, 0);
    return allocatedQty + line.warehouseReservedQty < line.qty;
  });
  if (short.length) throw conflict(`These SKUs still need a vendor: ${short.map((line) => line.sku).join(', ')}`);

  const vendors = await tx.purchaseOrderAllocation.groupBy({ by: ['vendorId'], where: { line: { poId: salesOrderId } } });
  if (!vendors.length) {
    const anyNeed = lines.some((line) => line.qty > line.warehouseReservedQty);
    if (anyNeed) throw conflict('No vendor is assigned. Check the AFK selling price and vendor prices in Items before confirming.');
    return 0;
  }

  const existing = await tx.vendorPo.count({ where: { salesOrderId } });
  for (const [i, vendor] of vendors.entries()) {
    await tx.vendorPo.create({
      data: { salesOrderId, vendorId: vendor.vendorId, number: `PO-${so.poNo}-${String(existing + i + 1).padStart(3, '0')}` },
    });
  }
  return vendors.length;
}

/** Reserve warehouse stock and give each uncovered line to the best vendor, without asking the vendor first. */
async function assignWithoutAsking(tx: Tx, salesOrderId: string) {
  const order = await tx.purchaseOrder.findUnique({
    where: { id: salesOrderId },
    include: { lines: { include: { allocations: true, product: { include: { vendors: { include: { vendor: true } } } } } } },
  });
  if (!order || order.status !== 'UNCONFIRMED') return;

  for (const line of order.lines) {
    await reserveWarehouseForLine(tx, line.id);
    const fresh = await tx.purchaseOrderLine.findUniqueOrThrow({
      where: { id: line.id },
      include: { allocations: true, product: { include: { vendors: { include: { vendor: true } } } } },
    });
    await clampAllocations(tx, line.id);
    const current = await tx.purchaseOrderAllocation.findMany({ where: { lineId: line.id } });
    const remaining = fresh.qty - fresh.warehouseReservedQty - current.reduce((n, allocation) => n + allocation.qty, 0);
    if (remaining <= 0 || !fresh.product) continue;

    const excluded = new Set(current.map((allocation) => allocation.vendorId));
    const offers = fresh.product.vendors.filter((link) => link.vendor.isActive && !excluded.has(link.vendorId)).map(offerFromLink);
    const pick = pickVendor(offers, fresh.product.afkRate === null ? null : Number(fresh.product.afkRate));
    if (!pick.vendor) continue;

    await tx.purchaseOrderAllocation.create({
      data: {
        lineId: line.id,
        productId: fresh.product.id,
        vendorId: pick.vendor.vendorId,
        qty: remaining,
        whRate: pick.vendor.whRate,
      },
    });
  }
}

/**
 * When Pre Purchase Orders are off, finish segregation and create draft purchase orders
 * as soon as every unit has a vendor or warehouse cover.
 */
export async function settleWithoutPpo(tx: Tx, salesOrderId: string, userId: string | null) {
  if (await ppoEnabled(tx)) return false;
  await assignWithoutAsking(tx, salesOrderId);

  const order = await tx.purchaseOrder.findUnique({ where: { id: salesOrderId }, select: { status: true } });
  if (!order || order.status !== 'UNCONFIRMED') return false;

  const lines = await tx.purchaseOrderLine.findMany({
    where: { poId: salesOrderId },
    select: { id: true, qty: true, warehouseReservedQty: true, allocations: { select: { qty: true } } },
  });
  const covered = lines.every((line) => line.allocations.reduce((n, allocation) => n + allocation.qty, 0) + line.warehouseReservedQty >= line.qty);
  if (!covered) return false;

  await createPurchaseOrders(tx, salesOrderId, userId);
  return true;
}

/** Next purchase-order number for a sales order, e.g. PO-SO-1-003. */
export async function nextVendorPoNumber(tx: Tx, salesOrderId: string, poNo: string) {
  const existing = await tx.vendorPo.findMany({ where: { salesOrderId }, select: { number: true } });
  const highest = existing.reduce((max, row) => {
    const n = Number(row.number.split('-').pop());
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
  return `PO-${poNo}-${String(highest + 1).padStart(3, '0')}`;
}
