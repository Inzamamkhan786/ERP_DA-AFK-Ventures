import { Router } from 'express';
import type { Prisma } from '../../generated/prisma/client.js';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { hasPositiveProfit, offerFromLink, pickVendor } from '../../shared/allocation.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { reserveWarehouseForLine } from '../../shared/warehouse-stock.js';
import { settleWithoutPpo } from '../../shared/order-flow.js';
import { ppoEnabled } from '../../shared/settings.js';

export const segregationRouter = Router();
segregationRouter.use(requireAuth, requireRole('ADMIN', 'PURCHASE', 'SALES', 'ACCOUNTS', 'VENDOR'));

/** Keep vendor shares within the units still needed after AFK warehouse stock is reserved. */
async function clampAllocations(tx: Prisma.TransactionClient, lineId: string) {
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

/** Ask the next profitable vendor for the full uncovered quantity. */
async function offerRemainder(tx: Prisma.TransactionClient, lineId: string, salesOrderId: string) {
  // A line has only one open offer. Later vendors wait until this one acknowledges it.
  if (await tx.segregationRequest.count({ where: { lineId, status: 'PENDING' } })) return false;
  const line = await tx.purchaseOrderLine.findUniqueOrThrow({ where: { id: lineId }, include: { product: { include: { vendors: { include: { vendor: true } } } }, allocations: true } });
  if (!line.product) return false;
  const previous = await tx.segregationRequest.findMany({ where: { lineId }, select: { vendorId: true } });
  const asked = new Set(previous.map((r) => r.vendorId));
  // Admin may already have chosen a vendor for a full tie. Send that request instead of ranking again.
  const chosen = line.allocations.find((allocation) => !asked.has(allocation.vendorId));
  if (chosen) {
    await tx.segregationRequest.create({
      data: { salesOrderId, lineId, vendorId: chosen.vendorId, requestedQty: chosen.qty },
    });
    return true;
  }
  // Cocoblue need minus AFK warehouse reserve minus what vendors already cover
  const remaining = line.qty - line.warehouseReservedQty - line.allocations.reduce((n, a) => n + a.qty, 0);
  if (remaining <= 0) return false;
  const excluded = new Set([...asked, ...line.allocations.map((a) => a.vendorId)]);
  const offers = line.product.vendors.filter((v) => v.vendor.isActive && !excluded.has(v.vendorId)).map(offerFromLink);
  const pick = pickVendor(offers, line.product.afkRate === null ? null : Number(line.product.afkRate));
  if (!pick.vendor) return false;

  // This allocation is provisional. The vendor's reply replaces it with the quantity they can supply.
  await tx.purchaseOrderAllocation.create({
    data: {
      lineId,
      productId: line.product.id,
      vendorId: pick.vendor.vendorId,
      qty: remaining,
      whRate: pick.vendor.whRate,
    },
  });
  await tx.segregationRequest.create({
    data: { salesOrderId, lineId, vendorId: pick.vendor.vendorId, requestedQty: remaining },
  });
  return true;
}

/** Every Pre Purchase Order request, for our team: who was asked for what, and how they replied. */
segregationRouter.get('/', requireRole('ADMIN', 'PURCHASE', 'SALES', 'ACCOUNTS'), asyncHandler(async (_req, res) => {
  const requests = await prisma.segregationRequest.findMany({
    orderBy: { sentAt: 'desc' },
    include: {
      vendor: { select: { id: true, name: true, warehouseName: true } },
      salesOrder: { select: { id: true, poNo: true, expectedDate: true, status: true } },
      line: { select: { id: true, sku: true, title: true, asin: true, qty: true, warehouseReservedQty: true, productId: true } },
    },
  });
  // a sheet without a Title or ASIN column leaves those blank on the line, so fall back to the item in Items
  const productIds = [...new Set(requests.map((r) => r.line.productId).filter((id): id is string => id !== null))];
  const products = new Map((await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, asin: true } })).map((p) => [p.id, p]));
  res.json({
    requests: requests.map(({ line: { productId, ...line }, ...request }) => {
      const product = productId ? products.get(productId) : undefined;
      return { ...request, line: { ...line, asin: line.asin || product?.asin || null, title: line.title || product?.name || null } };
    }),
  });
}));

segregationRouter.get('/mine', requireRole('VENDOR'), asyncHandler(async (req, res) => {
  if (!req.user!.vendorId) throw forbidden('Vendor account is not linked');
  const requests = await prisma.segregationRequest.findMany({
    where: { vendorId: req.user!.vendorId }, orderBy: { sentAt: 'desc' },
    include: {
      salesOrder: { select: { id: true, poNo: true, expectedDate: true } },
      line: {
        select: {
          sku: true,
          title: true,
          asin: true,
          qty: true,
          warehouseReservedQty: true,
          productId: true,
          allocations: { select: { vendorId: true, qty: true } },
        },
      },
    },
  });
  const productIds = [...new Set(requests.map((request) => request.line.productId).filter((id): id is string => id !== null))];
  const stockLinks = await prisma.productVendor.findMany({
    where: { vendorId: req.user!.vendorId, productId: { in: productIds } },
    select: { productId: true, inventory: true },
  });
  const stockByProduct = new Map(stockLinks.map((link) => [link.productId, link.inventory]));

  const visibleRequests = requests.map((request) => {
    const otherAllocatedQty = request.line.allocations.reduce((total, allocation) => {
      return total + (allocation.vendorId === request.vendorId ? 0 : allocation.qty);
    }, 0);
    const { allocations, productId, warehouseReservedQty, ...line } = request.line;
    const maxAcceptableQty = Math.max(0, line.qty - warehouseReservedQty - otherAllocatedQty);
    return {
      ...request,
      requestedQty: request.status === 'PENDING' ? maxAcceptableQty : request.requestedQty,
      line,
      reportedStock: productId ? stockByProduct.get(productId) ?? null : null,
    };
  });
  res.json({ requests: visibleRequests });
}));

segregationRouter.get('/notifications', requireRole('ADMIN'), asyncHandler(async (req, res) => {
  const notifications = await prisma.adminNotification.findMany({ where: { userId: req.user!.id }, orderBy: { createdAt: 'desc' }, take: 100 });
  res.json({ notifications });
}));

segregationRouter.post('/notifications/:id/read', requireRole('ADMIN'), asyncHandler(async (req, res) => {
  await prisma.adminNotification.updateMany({ where: { id: String(req.params.id), userId: req.user!.id }, data: { readAt: new Date() } });
  res.json({ ok: true });
}));

segregationRouter.post('/orders/:id/share', requireRole('ADMIN', 'PURCHASE'), asyncHandler(async (req, res) => {
  if (!(await ppoEnabled())) throw conflict('Pre Purchase Orders are turned off');
  const salesOrderId = String(req.params.id);
  const count = await prisma.$transaction(async (tx) => {
    const order = await tx.purchaseOrder.findUnique({ where: { id: salesOrderId }, include: { lines: { include: { allocations: true } } } });
    if (!order) throw notFound('Sales order not found');
    if (order.status !== 'UNCONFIRMED') throw conflict('Sales order is already confirmed');
    let sent = 0;
    for (const line of order.lines) {
      const prior = await tx.segregationRequest.findMany({ where: { lineId: line.id }, select: { vendorId: true } });
      // Existing proposals are recalculated using current profit when first shared.
      if (!prior.length) {
        // Cover Cocoblue demand from AFK warehouse stock first; vendors get only the shortfall.
        await reserveWarehouseForLine(tx, line.id);
        const fresh = await tx.purchaseOrderLine.findUniqueOrThrow({
          where: { id: line.id },
          include: { product: { include: { vendors: { include: { vendor: true } } } }, allocations: true },
        });
        const remaining = fresh.qty - fresh.warehouseReservedQty;
        const offers = (fresh.product?.vendors ?? []).filter((v) => v.vendor.isActive).map(offerFromLink);
        const pick = pickVendor(offers, fresh.product?.afkRate == null ? null : Number(fresh.product.afkRate));
        if (pick.manual && fresh.allocations.length) {
          await clampAllocations(tx, line.id);
        } else {
          await tx.purchaseOrderAllocation.deleteMany({ where: { lineId: line.id } });
        }
        if (remaining <= 0) continue;
      }
      if (await offerRemainder(tx, line.id, salesOrderId)) sent++;
    }
    return sent;
  });
  res.json({ ok: true, sent: count });
}));

const chooseSchema = z.object({ vendorId: z.string().trim().min(1) });
/** Admin picks the vendor when Wh TP, TAT and inventory all tie. */
segregationRouter.post('/lines/:lineId/choose', requireRole('ADMIN', 'PURCHASE', 'SALES'), validate(chooseSchema), asyncHandler(async (req, res) => {
  const lineId = String(req.params.lineId);
  const { vendorId } = req.body as z.infer<typeof chooseSchema>;

  await prisma.$transaction(async (tx) => {
    const line = await tx.purchaseOrderLine.findUnique({
      where: { id: lineId },
      include: { po: { select: { id: true, status: true } }, allocations: true, product: { include: { vendors: { include: { vendor: true } } } } },
    });
    if (!line) throw notFound('Order line not found');
    if (line.po.status !== 'UNCONFIRMED') throw conflict('This sales order is already confirmed');
    if (!line.product) throw badRequest('This SKU is not in Items');
    if (await tx.segregationRequest.count({ where: { lineId, status: 'PENDING' } })) {
      throw conflict('Wait for the current vendor to reply before choosing another');
    }

    const remaining = line.qty - line.warehouseReservedQty - line.allocations.reduce((n, a) => n + a.qty, 0);
    if (remaining <= 0) throw conflict('No units still need a vendor');

    const asked = new Set((await tx.segregationRequest.findMany({ where: { lineId }, select: { vendorId: true } })).map((r) => r.vendorId));
    if (asked.has(vendorId) || line.allocations.some((a) => a.vendorId === vendorId)) {
      throw conflict('This vendor has already been asked about this SKU');
    }

    const vendorOffer = line.product.vendors.find((link) => link.vendorId === vendorId);
    if (!vendorOffer?.vendor.isActive || !hasPositiveProfit(
      line.product.afkRate === null ? null : Number(line.product.afkRate),
      vendorOffer.whRate === null ? null : Number(vendorOffer.whRate),
    )) {
      throw badRequest('Choose an active vendor with a profitable rate for this SKU');
    }

    await tx.purchaseOrderAllocation.create({
      data: {
        lineId,
        productId: line.product.id,
        vendorId,
        qty: remaining,
        whRate: vendorOffer.whRate,
      },
    });

    const shared = await tx.segregationRequest.count({ where: { salesOrderId: line.po.id } });
    if (shared && (await ppoEnabled(tx))) {
      await tx.segregationRequest.create({
        data: { salesOrderId: line.po.id, lineId, vendorId, requestedQty: remaining },
      });
    }
    await settleWithoutPpo(tx, line.po.id, req.user!.id);
  });

  res.json({ ok: true });
}));

const reassignSchema = z.object({ vendorId: z.string().trim().min(1) });
segregationRouter.post('/:id/reassign', requireRole('ADMIN'), validate(reassignSchema), asyncHandler(async (req, res) => {
  if (!(await ppoEnabled())) throw conflict('Pre Purchase Orders are turned off');
  const requestId = String(req.params.id);
  const { vendorId } = req.body as z.infer<typeof reassignSchema>;

  await prisma.$transaction(async (tx) => {
    const request = await tx.segregationRequest.findUnique({
      where: { id: requestId },
      include: { line: { include: { po: { select: { status: true } } } } },
    });
    if (!request) throw notFound('Pre Purchase Order request not found');
    if (request.status !== 'PENDING') throw conflict('Only a pending request can change vendors');
    if (request.line.po.status !== 'UNCONFIRMED') throw conflict('This sales order is already confirmed');
    if (!request.line.productId) throw badRequest('This SKU is not in Items');
    if (vendorId === request.vendorId) throw badRequest('Choose a different vendor');

    const previouslyAsked = await tx.segregationRequest.count({ where: { lineId: request.lineId, vendorId } });
    if (previouslyAsked) throw conflict('This vendor has already been asked about this SKU');

    const vendorOffer = await tx.productVendor.findUnique({
      where: { productId_vendorId: { productId: request.line.productId, vendorId } },
      include: { vendor: { select: { isActive: true } }, product: { select: { afkRate: true } } },
    });
    if (!vendorOffer?.vendor.isActive || !hasPositiveProfit(
      vendorOffer.product.afkRate === null ? null : Number(vendorOffer.product.afkRate),
      vendorOffer.whRate === null ? null : Number(vendorOffer.whRate),
    )) {
      throw badRequest('Choose an active vendor with a profitable rate for this SKU');
    }

    const allocation = await tx.purchaseOrderAllocation.findFirst({
      where: { lineId: request.lineId, vendorId: request.vendorId },
    });
    if (!allocation) throw conflict('This vendor is no longer assigned to this SKU');

    const otherAllocations = await tx.purchaseOrderAllocation.findMany({
      where: { lineId: request.lineId, id: { not: allocation.id } },
      select: { qty: true, vendorId: true },
    });
    if (otherAllocations.some((other) => other.vendorId === vendorId)) {
      throw conflict('This vendor is already assigned to this SKU');
    }
    const otherAllocatedQty = otherAllocations.reduce((total, other) => total + other.qty, 0);
    const requestedQty = request.line.qty - request.line.warehouseReservedQty - otherAllocatedQty;
    if (requestedQty <= 0) throw conflict('No units still need a vendor');

    const updated = await tx.segregationRequest.updateMany({
      where: { id: requestId, status: 'PENDING', vendorId: request.vendorId },
      data: { vendorId, requestedQty, sentAt: new Date() },
    });
    if (!updated.count) throw conflict('This request changed. Refresh and try again');

    await tx.purchaseOrderAllocation.update({
      where: { id: allocation.id },
      data: { vendorId, qty: requestedQty, whRate: vendorOffer.whRate },
    });
  });

  res.json({ ok: true });
}));

const respondSchema = z.object({
  acceptedQty: z.number().int().min(0),
  reason: z.string().trim().max(500).optional(),
});
segregationRouter.post('/:id/respond', requireRole('VENDOR'), validate(respondSchema), asyncHandler(async (req, res) => {
  if (!(await ppoEnabled())) throw conflict('Pre Purchase Orders are turned off');
  const id = String(req.params.id);
  const { acceptedQty, reason } = req.body as z.infer<typeof respondSchema>;
  const request = await prisma.segregationRequest.findUnique({ where: { id } });
  if (!request) throw notFound('This Pre Purchase Order request was not found');
  if (!req.user!.vendorId || request.vendorId !== req.user!.vendorId) throw forbidden('This request belongs to another vendor');
  if (request.status !== 'PENDING') throw conflict('You already replied to this request');
  await prisma.$transaction(async (tx) => {
    const allocation = await tx.purchaseOrderAllocation.findFirst({ where: { lineId: request.lineId, vendorId: request.vendorId } });
    if (!allocation) throw conflict('This request is no longer open');

    const line = await tx.purchaseOrderLine.findUniqueOrThrow({
      where: { id: request.lineId },
      select: { sku: true, qty: true, warehouseReservedQty: true, po: { select: { status: true } } },
    });
    if (line.po.status !== 'UNCONFIRMED') {
      throw conflict('This sales order is already confirmed');
    }

    const otherAllocations = await tx.purchaseOrderAllocation.findMany({
      where: { lineId: request.lineId, id: { not: allocation.id } },
      select: { qty: true },
    });
    const otherAllocatedQty = otherAllocations.reduce((total, other) => total + other.qty, 0);
    const maxAcceptableQty = line.qty - line.warehouseReservedQty - otherAllocatedQty;
    if (acceptedQty > maxAcceptableQty) {
      throw badRequest(`You can confirm up to ${maxAcceptableQty} ${maxAcceptableQty === 1 ? 'unit' : 'units'} for this SKU`);
    }
    if (acceptedQty < maxAcceptableQty && !reason?.trim()) {
      throw badRequest('Give a reason if you cannot supply the full quantity');
    }
    const replyReason = acceptedQty < maxAcceptableQty ? reason?.trim() || null : null;

    const changed = await tx.segregationRequest.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        requestedQty: maxAcceptableQty,
        acceptedQty,
        reason: replyReason,
        status: acceptedQty === 0 ? 'REJECTED' : acceptedQty < maxAcceptableQty ? 'PARTIAL' : 'ACCEPTED',
        respondedAt: new Date(),
        respondedById: req.user!.id,
      },
    });
    if (!changed.count) throw conflict('You already replied to this request');

    if (acceptedQty === 0) {
      await tx.purchaseOrderAllocation.delete({ where: { id: allocation.id } });
    } else {
      await tx.purchaseOrderAllocation.update({ where: { id: allocation.id }, data: { qty: acceptedQty } });
    }
    const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: request.vendorId }, select: { name: true } });
    const admins = await tx.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
    const message = acceptedQty === 0
      ? `${vendor.name} cannot supply ${line.sku}${replyReason ? `. ${replyReason}` : ''}`
      : acceptedQty < maxAcceptableQty
        ? `${vendor.name} can supply ${acceptedQty} of ${maxAcceptableQty} units for ${line.sku}${replyReason ? `. ${replyReason}` : ''}`
        : `${vendor.name} can supply all ${acceptedQty} units for ${line.sku}`;
    await tx.adminNotification.createMany({ data: admins.map((a) => ({ userId: a.id, salesOrderId: request.salesOrderId, message })) });
    await offerRemainder(tx, request.lineId, request.salesOrderId);
  });
  res.json({ ok: true });
}));
