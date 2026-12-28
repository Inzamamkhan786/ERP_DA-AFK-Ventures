import { Router } from 'express';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Request } from 'express';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { dispatchableOf, outstandingOf, progressOf, shortOf } from '../../shared/fulfilment.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { withGst } from '../../shared/vendor-payments.js';
import { nextVendorPoNumber } from '../../shared/order-flow.js';
import { ppoEnabled } from '../../shared/settings.js';
import { offerFromLink, pickVendor } from '../../shared/allocation.js';
import { generateDispatchInvoice } from '../../shared/dispatch-invoice.js';

export const vendorPosRouter = Router();

// staff see every purchase order; a vendor login sees only its own vendor's, and only once they are raised.
// The warehouse works from shipments alone and never sees PO prices.
vendorPosRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS', 'VENDOR'));

/** Extra filter for the caller: nothing for staff, "my vendor, not drafts" for a vendor login. */
async function visibleTo(req: Request) {
  if (req.user!.role !== 'VENDOR') return {};
  const me = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { vendorId: true } });
  if (!me?.vendorId) throw forbidden('This account is not linked to a vendor');
  return { vendorId: me.vendorId, status: { not: 'DRAFT' as const } };
}

/** The vendor details a PO shows: frozen at the moment it was raised, live while it is still a draft. */
interface VendorDetails {
  name: string;
  warehouseName: string | null;
  phone: string | null;
  gstin: string | null;
  gstPercent: number | null;
  poChannel: string | null;
  /** Days the vendor promised to make and send an order. */
  tatDays: number | null;
}

type VendorRow = { id: string; name: string; warehouseName: string | null; phone: string | null; gstin: string | null; gstPercent: unknown; tatDays: number | null; poChannel?: { name: string } | null };

const liveDetails = (v: VendorRow): VendorDetails => ({
  name: v.name,
  warehouseName: v.warehouseName,
  phone: v.phone,
  gstin: v.gstin,
  gstPercent: v.gstPercent === null ? null : Number(v.gstPercent),
  poChannel: v.poChannel?.name ?? null,
  tatDays: v.tatDays,
});

// POs raised before TAT existed have no TAT in their snapshot, so they fall back to the vendor's current one
const detailsOf = (po: { vendorSnapshot: unknown; vendor: VendorRow }): VendorDetails =>
  po.vendorSnapshot ? { tatDays: po.vendor.tatDays, ...(po.vendorSnapshot as Partial<VendorDetails>) } as VendorDetails : liveDetails(po.vendor);

/** The lines of a vendor PO are the allocations the engine gave that vendor on that sales order. */
async function loadLines(salesOrderId: string, vendorId: string) {
  const allocations = await prisma.purchaseOrderAllocation.findMany({
    where: { vendorId, line: { poId: salesOrderId } },
    include: { line: true },
    orderBy: { line: { sku: 'asc' } },
  });
  // a sheet without a Title column leaves the line's title blank, so use the item's name from Items
  const productIds = [...new Set(allocations.map((a) => a.line.productId).filter((x): x is string => !!x))];
  const names = new Map((await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, asin: true } })).map((p) => [p.id, p]));
  const progress = await progressOf(allocations.map((a) => a.id));
  return allocations.map((a) => {
    const rate = a.whRate === null ? null : Number(a.whRate);
    const p = progress.get(a.id)!;
    return {
      id: a.id,
      sku: a.line.sku,
      asin: a.line.asin || (a.line.productId ? names.get(a.line.productId)?.asin : null) || null,
      title: a.line.title || (a.line.productId ? names.get(a.line.productId)?.name : null) || null,
      hsn: a.line.hsn,
      qty: a.qty,
      whRate: rate,
      amount: rate === null ? null : a.qty * rate,
      expectedDate: a.line.expectedDate,
      received: p.received,
      inTransit: p.inTransit,
      outstanding: outstandingOf(a.qty, p),
      dispatchable: dispatchableOf(a.qty, p),
    };
  });
}

/** Subtotal, GST and total for a set of lines; GST comes from the vendor's GST %. A missing rate makes the money totals unknown. */
function totalsOf(lines: Awaited<ReturnType<typeof loadLines>>, gstPercent: number | null) {
  const units = lines.reduce((n, l) => n + l.qty, 0);
  const known = lines.every((l) => l.amount !== null);
  const subtotal = known ? lines.reduce((n, l) => n + (l.amount ?? 0), 0) : null;
  const gst = subtotal === null || gstPercent === null ? null : Math.round(subtotal * gstPercent) / 100;
  return { units, subtotal, gstPercent, gst, total: subtotal === null ? null : subtotal + (gst ?? 0) };
}

vendorPosRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const pos = await prisma.vendorPo.findMany({
      where: await visibleTo(req),
      orderBy: { seq: 'desc' },
      include: { vendor: { select: { id: true, name: true, tatDays: true, gstPercent: true } }, salesOrder: { select: { id: true, poNo: true, expectedDate: true, createdAt: true } } },
    });
    const allocations = pos.length
      ? await prisma.purchaseOrderAllocation.findMany({
          where: { OR: pos.map((p) => ({ vendorId: p.vendorId, line: { poId: p.salesOrderId } })) },
          include: { line: { select: { poId: true } } },
        })
      : [];
    const [progress, shipments] = await Promise.all([
      progressOf(allocations.map((a) => a.id)),
      // a received dispatch is one with its GRN done
      pos.length ? prisma.dispatch.groupBy({ by: ['vendorPoId', 'status'], where: { vendorPoId: { in: pos.map((p) => p.id) } }, _count: { _all: true } }) : [],
    ]);
    const sums = new Map<string, { lines: number; units: number; dispatched: number; received: number; inTransit: number; short: number; amount: number; receivedAmount: number; unknownRate: boolean }>();
    for (const a of allocations) {
      const key = `${a.line.poId}:${a.vendorId}`;
      const cur = sums.get(key) ?? { lines: 0, units: 0, dispatched: 0, received: 0, inTransit: 0, short: 0, amount: 0, receivedAmount: 0, unknownRate: false };
      const p = progress.get(a.id)!;
      const received = Math.min(p.received, a.qty);
      cur.lines += 1;
      cur.units += a.qty;
      cur.dispatched += Math.min(p.dispatched, a.qty);
      cur.received += received;
      cur.inTransit += p.inTransit;
      cur.short += shortOf(p);
      if (a.whRate === null) cur.unknownRate = true;
      else {
        cur.amount += a.qty * Number(a.whRate);
        cur.receivedAmount += received * Number(a.whRate);
      }
      sums.set(key, cur);
    }
    const countOf = (id: string, status: 'IN_TRANSIT' | 'RECEIVED') => shipments.find((s) => s.vendorPoId === id && s.status === status)?._count._all ?? 0;
    const paidByPo = pos.length
      ? await prisma.vendorPayment.groupBy({ by: ['vendorPoId'], where: { vendorPoId: { in: pos.map((p) => p.id) } }, _sum: { amount: true } })
      : [];
    const paidOf = (id: string) => Number(paidByPo.find((p) => p.vendorPoId === id)?._sum.amount ?? 0);
    res.json({
      purchaseOrders: pos.map((p) => {
        const s = sums.get(`${p.salesOrderId}:${p.vendorId}`);
        return {
          id: p.id,
          number: p.number,
          status: p.status,
          createdAt: p.createdAt,
          raisedAt: p.raisedAt,
          // the TAT frozen when the PO was raised; a draft (or a PO raised before TAT existed) uses the vendor's current one
          tatDays: (p.vendorSnapshot as Partial<VendorDetails> | null)?.tatDays ?? p.vendor.tatDays,
          vendor: p.vendor,
          salesOrder: p.salesOrder,
          lines: s?.lines ?? 0,
          units: s?.units ?? 0,
          dispatched: s?.dispatched ?? 0,
          received: s?.received ?? 0,
          inTransit: s?.inTransit ?? 0,
          short: s?.short ?? 0,
          outstanding: (s?.units ?? 0) - (s?.received ?? 0),
          amount: s && !s.unknownRate ? s.amount : null,
          receivedAmount: s && !s.unknownRate ? s.receivedAmount : null,
          ...(() => {
            const gst = (p.vendorSnapshot as Partial<VendorDetails> | null)?.gstPercent ?? (p.vendor.gstPercent == null ? null : Number(p.vendor.gstPercent));
            const receivedValue = s && !s.unknownRate ? withGst(s.receivedAmount, gst).total : null;
            const paid = paidOf(p.id);
            return { receivedValue, paid, due: receivedValue === null ? null : Math.round(Math.max(0, receivedValue - paid) * 100) / 100 };
          })(),
          dispatches: countOf(p.id, 'IN_TRANSIT') + countOf(p.id, 'RECEIVED'),
          grns: countOf(p.id, 'RECEIVED'),
        };
      }),
    });
  }),
);

/**
 * Every ASIN on a purchase order, with how far each PO holding it has got. Lines from a sheet without an ASIN use
 * the item's ASIN from Items; a SKU with no ASIN anywhere is grouped on its own under its SKU.
 */
vendorPosRouter.get(
  '/by-asin',
  asyncHandler(async (req, res) => {
    const pos = await prisma.vendorPo.findMany({
      where: await visibleTo(req),
      select: { id: true, number: true, status: true, salesOrderId: true, vendorId: true, vendor: { select: { id: true, name: true } }, salesOrder: { select: { id: true, poNo: true } } },
    });
    const allocations = pos.length
      ? await prisma.purchaseOrderAllocation.findMany({
          where: { OR: pos.map((p) => ({ vendorId: p.vendorId, line: { poId: p.salesOrderId } })) },
          include: { line: { select: { poId: true, sku: true, asin: true, title: true, productId: true } } },
        })
      : [];
    const productIds = [...new Set(allocations.map((a) => a.line.productId).filter((x): x is string => !!x))];
    const products = new Map((await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, asin: true } })).map((p) => [p.id, p]));
    const poOf = new Map(pos.map((p) => [`${p.salesOrderId}:${p.vendorId}`, p]));
    const progress = await progressOf(allocations.map((a) => a.id));

    type PoPart = { id: string; number: string; status: string; vendor: { id: string; name: string }; salesOrder: { id: string; poNo: string }; units: number; dispatched: number; inTransit: number; received: number; short: number; outstanding: number; amount: number | null };
    const groups = new Map<string, { asin: string | null; skus: Set<string>; title: string | null; pos: Map<string, PoPart> }>();
    for (const a of allocations) {
      const po = poOf.get(`${a.line.poId}:${a.vendorId}`);
      if (!po) continue;
      const product = a.line.productId ? products.get(a.line.productId) : undefined;
      const asin = a.line.asin || product?.asin || null;
      const key = asin ? `asin:${asin.toUpperCase()}` : `sku:${a.line.sku}`;
      const group = groups.get(key) ?? { asin, skus: new Set<string>(), title: null, pos: new Map<string, PoPart>() };
      group.skus.add(a.line.sku);
      group.title ??= a.line.title || product?.name || null;
      const p = progress.get(a.id)!;
      const part = group.pos.get(po.id) ?? { id: po.id, number: po.number, status: po.status, vendor: po.vendor, salesOrder: po.salesOrder, units: 0, dispatched: 0, inTransit: 0, received: 0, short: 0, outstanding: 0, amount: 0 };
      part.units += a.qty;
      part.dispatched += Math.min(p.dispatched, a.qty);
      part.inTransit += p.inTransit;
      part.received += Math.min(p.received, a.qty);
      part.short += shortOf(p);
      part.outstanding += outstandingOf(a.qty, p);
      part.amount = part.amount === null || a.whRate === null ? null : part.amount + a.qty * Number(a.whRate);
      group.pos.set(po.id, part);
      groups.set(key, group);
    }
    res.json({
      asins: [...groups.entries()].map(([key, g]) => ({
        key,
        asin: g.asin,
        skus: [...g.skus].sort(),
        title: g.title,
        purchaseOrders: [...g.pos.values()].sort((x, y) => y.number.localeCompare(x.number, undefined, { numeric: true })),
      })),
    });
  }),
);

vendorPosRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const po = await prisma.vendorPo.findFirst({
      where: { id: String(req.params.id), ...(await visibleTo(req)) },
      include: { vendor: { include: { category: true, marketplace: true, poChannel: true } }, salesOrder: { select: { id: true, poNo: true, fileName: true } } },
    });
    if (!po) throw notFound('Purchase order not found');
    const lines = await loadLines(po.salesOrderId, po.vendorId);
    const details = detailsOf(po);
    const dispatches = await prisma.dispatch.findMany({
      where: { vendorPoId: po.id },
      orderBy: { seq: 'desc' },
      include: {
        lines: { select: { allocationId: true, qty: true } },
        grn: {
          select: {
            id: true,
            number: true,
            receivedAt: true,
            note: true,
            lines: { select: { allocationId: true, receivedQty: true } },
            payments: { orderBy: { paidAt: 'asc' }, select: { id: true, amount: true, utr: true, paidAt: true, note: true } },
          },
        },
      },
    });
    // each dispatch lists its items by SKU and ASIN, so the vendor can follow every unit from shipment to GRN
    const itemOf = new Map(lines.map((l) => [l.id, l]));
    const money = (n: number) => Math.round(n * 100) / 100;
    const mappedDispatches = dispatches.map((d) => {
          const items = d.lines
            .map((l) => {
              const item = itemOf.get(l.allocationId);
              return {
                allocationId: l.allocationId,
                sku: item?.sku ?? '',
                asin: item?.asin ?? null,
                title: item?.title ?? null,
                sent: l.qty,
                received: d.grn ? d.grn.lines.find((g) => g.allocationId === l.allocationId)?.receivedQty ?? 0 : null,
                whRate: item?.whRate ?? null,
              };
            })
            .sort((a, b) => a.sku.localeCompare(b.sku));
          const sentKnown = items.every((i) => i.whRate !== null);
          const gstPercent = details.gstPercent ?? null;
          const claim = withGst(sentKnown ? items.reduce((n, i) => n + i.sent * (i.whRate ?? 0), 0) : null, gstPercent);
          const recKnown = !!d.grn && items.every((i) => i.whRate !== null);
          const payable = d.grn ? withGst(recKnown ? items.reduce((n, i) => n + (i.received ?? 0) * (i.whRate ?? 0), 0) : null, gstPercent) : { subtotal: null, gst: null, total: null };
          const paid = d.grn ? money(d.grn.payments.reduce((n, p) => n + Number(p.amount), 0)) : 0;
          const due = !d.grn || payable.total === null ? null : money(Math.max(0, payable.total - paid));
          const payStatus = !d.grn ? 'WAITING_GRN' : payable.total === null ? 'DUE' : paid <= 0 ? 'DUE' : paid + 0.009 < payable.total ? 'PART_PAID' : 'PAID';
          return {
            id: d.id,
            number: d.number,
            status: d.status,
            challanNo: d.challanNo,
            vehicleNo: d.vehicleNo,
            note: d.note,
            invoiceFileName: d.invoiceFileName,
            dispatchedAt: d.dispatchedAt,
            skus: d.lines.length,
            units: d.lines.reduce((n, l) => n + l.qty, 0),
            claim: claim.total,
            payable: payable.total,
            paid,
            due,
            payStatus,
            payments: (d.grn?.payments ?? []).map((p) => ({ id: p.id, amount: Number(p.amount), utr: p.utr, paidAt: p.paidAt, note: p.note })),
            grn: d.grn && { id: d.grn.id, number: d.grn.number, receivedAt: d.grn.receivedAt, note: d.grn.note, units: d.grn.lines.reduce((n, l) => n + l.receivedQty, 0) },
            items,
          };
        });
    const receivedValue = mappedDispatches.every((d) => !d.grn || d.payable !== null)
      ? money(mappedDispatches.reduce((n, d) => n + (d.payable ?? 0), 0))
      : null;
    const paidTotal = money(mappedDispatches.reduce((n, d) => n + d.paid, 0));
    res.json({
      purchaseOrder: {
        id: po.id,
        number: po.number,
        status: po.status,
        raisedAt: po.raisedAt,
        acceptedAt: po.acceptedAt,
        createdAt: po.createdAt,
        salesOrder: po.salesOrder,
        vendor: { id: po.vendor.id, ...details },
        expectedDate: lines.find((l) => l.expectedDate)?.expectedDate ?? null,
        lines,
        totals: totalsOf(lines, details.gstPercent),
        money: {
          poValue: totalsOf(lines, details.gstPercent).total,
          receivedValue,
          paid: paidTotal,
          due: receivedValue === null ? null : money(Math.max(0, receivedValue - paidTotal)),
        },
        dispatches: mappedDispatches,
        ppoEnabled: await ppoEnabled(),
      },
    });
  }),
);

/** The PO as an Excel file the vendor can be sent. */
vendorPosRouter.get(
  '/:id/download',
  asyncHandler(async (req, res) => {
    const po = await prisma.vendorPo.findFirst({
      where: { id: String(req.params.id), ...(await visibleTo(req)) },
      include: { vendor: { include: { poChannel: true } }, salesOrder: { select: { poNo: true } } },
    });
    if (!po) throw notFound('Purchase order not found');
    const lines = await loadLines(po.salesOrderId, po.vendorId);
    const details = detailsOf(po);
    const gstPercent = details.gstPercent;
    const totals = totalsOf(lines, gstPercent);
    const number = po.number;

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(number);
    ws.columns = [{ width: 24 }, { width: 16 }, { width: 54 }, { width: 12 }, { width: 14 }, { width: 14 }, { width: 16 }];
    const info: [string, string | null][] = [
      ['Purchase Order', number],
      ['Date', po.createdAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })],
      ['Sales order', po.salesOrder.poNo],
      ['Vendor', details.name],
      ['Warehouse', details.warehouseName],
      ['GSTIN', details.gstin],
      ['Phone', details.phone],
    ];
    for (const [label, value] of info) {
      const row = ws.addRow([label, value ?? '']);
      row.getCell(1).font = { bold: true };
    }
    ws.addRow([]);
    const head = ws.addRow(['SKU', 'ASIN', 'Item name', 'Qty', 'Wh TP (₹)', 'Amount (₹)']);
    head.font = { bold: true };
    for (const l of lines) ws.addRow([l.sku, l.asin ?? '', l.title ?? '', l.qty, l.whRate ?? '', l.amount ?? '']);
    ws.addRow([]);
    const summary: [string, number | string | null][] = [
      ['Total units', totals.units],
      ['Subtotal (₹)', totals.subtotal],
      [gstPercent === null ? 'GST' : `GST @ ${gstPercent}% (₹)`, totals.gst],
      ['Total (₹)', totals.total],
    ];
    for (const [label, value] of summary) {
      const row = ws.addRow(['', '', label, '', '', value ?? '']);
      row.getCell(3).font = { bold: true };
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${number}-${details.name.replace(/[^A-Za-z0-9]+/g, '-')}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }),
);

/** Raise a draft PO: from now on the vendor can see it in their login. */
vendorPosRouter.post(
  '/:id/raise',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const po = await prisma.vendorPo.findUnique({ where: { id }, include: { vendor: { include: { poChannel: true } } } });
    if (!po) throw notFound('Purchase order not found');
    // the vendor's details are copied onto the PO now, so later edits to the vendor do not change a raised PO
    const done = await prisma.vendorPo.updateMany({
      where: { id, status: 'DRAFT' },
      data: { status: 'RAISED', raisedAt: new Date(), vendorSnapshot: { ...liveDetails(po.vendor) } },
    });
    if (!done.count) throw conflict('This purchase order has already been raised');
    res.json({ ok: true });
  }),
);

/** Raise every draft PO under one sales order in one step. */
vendorPosRouter.post(
  '/sales-orders/:salesOrderId/raise-all',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const salesOrderId = String(req.params.salesOrderId);
    const order = await prisma.purchaseOrder.findUnique({ where: { id: salesOrderId }, select: { id: true, poNo: true } });
    if (!order) throw notFound('Sales order not found');

    const drafts = await prisma.vendorPo.findMany({
      where: { salesOrderId, status: 'DRAFT' },
      include: { vendor: { include: { poChannel: true } } },
      orderBy: { number: 'asc' },
    });
    if (!drafts.length) throw conflict('There are no draft purchase orders left to raise for this sales order');

    const raisedAt = new Date();
    await prisma.$transaction(
      drafts.map((po) =>
        prisma.vendorPo.update({
          where: { id: po.id },
          data: { status: 'RAISED', raisedAt, vendorSnapshot: { ...liveDetails(po.vendor) } },
        }),
      ),
    );
    res.json({ ok: true, raised: drafts.length, poNo: order.poNo });
  }),
);

const acceptSchema = z.object({
  lines: z.array(z.object({ allocationId: z.string().uuid(), acceptedQty: z.number().int().min(0) })).optional(),
  reason: z.string().trim().max(500).optional(),
});

/** Give leftover units to the next vendor who does not already have a raised purchase order on this sales order. */
async function assignLeftover(tx: Prisma.TransactionClient, salesOrderId: string, lineId: string, leftover: number) {
  if (leftover <= 0) return 0;
  const line = await tx.purchaseOrderLine.findUniqueOrThrow({
    where: { id: lineId },
    include: { product: { include: { vendors: { include: { vendor: true } } } }, allocations: { select: { vendorId: true } }, po: { select: { poNo: true } } },
  });
  if (!line.product) return leftover;

  const taken = new Set(line.allocations.map((allocation) => allocation.vendorId));
  const locked = await tx.vendorPo.findMany({
    where: { salesOrderId, status: { not: 'DRAFT' } },
    select: { vendorId: true },
  });
  for (const po of locked) taken.add(po.vendorId);

  const offers = line.product.vendors.filter((link) => link.vendor.isActive && !taken.has(link.vendorId)).map(offerFromLink);
  const pick = pickVendor(offers, line.product.afkRate === null ? null : Number(line.product.afkRate));
  if (!pick.vendor) return leftover;

  await tx.purchaseOrderAllocation.create({
    data: {
      lineId,
      productId: line.product.id,
      vendorId: pick.vendor.vendorId,
      qty: leftover,
      whRate: pick.vendor.whRate,
    },
  });
  const existing = await tx.vendorPo.findUnique({ where: { salesOrderId_vendorId: { salesOrderId, vendorId: pick.vendor.vendorId } } });
  if (!existing) {
    await tx.vendorPo.create({
      data: { salesOrderId, vendorId: pick.vendor.vendorId, number: await nextVendorPoNumber(tx, salesOrderId, line.po.poNo) },
    });
  }
  return 0;
}

/**
 * The vendor accepts a raised PO. With Pre Purchase Orders on, acceptance is for the full quantity.
 * With them off, the vendor may accept part of each line; the rest goes to another vendor.
 */
vendorPosRouter.post(
  '/:id/accept',
  requireRole('VENDOR'),
  validate(acceptSchema),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const body = req.body as z.infer<typeof acceptSchema>;
    const mine = await visibleTo(req);
    const partialAllowed = !(await ppoEnabled());

    await prisma.$transaction(async (tx) => {
      const po = await tx.vendorPo.findFirst({ where: { id, vendorId: mine.vendorId } });
      if (!po) throw notFound('Purchase order not found');
      if (po.status !== 'RAISED') throw conflict('This purchase order has already been accepted');

      const allocations = await tx.purchaseOrderAllocation.findMany({
        where: { vendorId: po.vendorId, line: { poId: po.salesOrderId } },
        include: { line: { select: { sku: true } } },
      });

      if (!partialAllowed) {
        await tx.vendorPo.update({
          where: { id: po.id },
          data: { status: 'ACCEPTED', acceptedAt: new Date(), acceptedById: req.user!.id },
        });
        return;
      }

      if (!body.lines?.length) throw badRequest('Enter the quantity you can supply for each item');
      const given = new Map(body.lines.map((line) => [line.allocationId, line.acceptedQty]));
      if (given.size !== body.lines.length) throw badRequest('An item is listed twice');
      for (const allocation of allocations) {
        if (!given.has(allocation.id)) throw badRequest(`${allocation.line.sku}: enter the quantity you can supply`);
        const acceptedQty = given.get(allocation.id)!;
        if (acceptedQty > allocation.qty) throw badRequest(`${allocation.line.sku}: you can accept up to ${allocation.qty}`);
      }
      for (const allocationId of given.keys()) {
        if (!allocations.some((allocation) => allocation.id === allocationId)) throw badRequest('An item is not on this purchase order');
      }

      const short = allocations.some((allocation) => (given.get(allocation.id) ?? 0) < allocation.qty);
      if (short && !body.reason?.trim()) throw badRequest('Give a reason if you cannot supply the full quantity');

      let unassigned = 0;
      for (const allocation of allocations) {
        const acceptedQty = given.get(allocation.id)!;
        const leftover = allocation.qty - acceptedQty;
        if (acceptedQty === 0) await tx.purchaseOrderAllocation.delete({ where: { id: allocation.id } });
        else if (leftover > 0) await tx.purchaseOrderAllocation.update({ where: { id: allocation.id }, data: { qty: acceptedQty } });
        unassigned += await assignLeftover(tx, po.salesOrderId, allocation.lineId, leftover);
      }

      const kept = allocations.reduce((n, allocation) => n + (given.get(allocation.id) ?? 0), 0);
      if (kept === 0) {
        await tx.vendorPo.delete({ where: { id: po.id } });
      } else {
        await tx.vendorPo.update({
          where: { id: po.id },
          data: { status: 'ACCEPTED', acceptedAt: new Date(), acceptedById: req.user!.id },
        });
      }

      const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: po.vendorId }, select: { name: true } });
      const admins = await tx.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
      const message = short
        ? `${vendor.name} accepted part of ${po.number}${body.reason?.trim() ? `. ${body.reason.trim()}` : ''}${unassigned ? `. ${unassigned} units still need a vendor.` : '. The rest was given to another vendor.'}`
        : `${vendor.name} accepted ${po.number}`;
      if (admins.length) await tx.adminNotification.createMany({ data: admins.map((admin) => ({ userId: admin.id, salesOrderId: po.salesOrderId, message })) });
    });
    res.json({ ok: true });
  }),
);

const text = z.string().trim().max(200).nullish().transform((v) => v || null);

const dispatchSchema = z.object({
  challanNo: text,
  vehicleNo: text,
  note: text,
  lines: z.array(z.object({ allocationId: z.string().uuid(), qty: z.number().int().min(0) })).min(1),
});

/**
 * The vendor sends goods from its warehouse to our main warehouse against an accepted PO. Any part of what is still
 * outstanding can go; the rest can follow in later dispatches. Our team can also record one on the vendor's behalf.
 */
type DispatchInput = z.infer<typeof dispatchSchema>;

/** Creates one dispatch inside a transaction. The caller locks the purchase order first. */
async function createDispatch(tx: Prisma.TransactionClient, id: string, body: DispatchInput, userId: string, mine: object) {
  const wanted = body.lines.filter((l) => l.qty > 0);
  if (!wanted.length) throw badRequest('Enter the quantity you are sending for at least one item');
  if (new Set(wanted.map((l) => l.allocationId)).size !== wanted.length) throw badRequest('An item is listed twice');

  const po = await tx.vendorPo.findFirst({ where: { id, ...mine } });
  if (!po) throw notFound('Purchase order not found');
  if (po.status !== 'ACCEPTED' && po.status !== 'PART_RECEIVED') {
    throw conflict(po.status === 'RECEIVED' ? `Everything on ${po.number} has already been received` : `${po.number} must be accepted before it can be dispatched`);
  }
  const allocations = await tx.purchaseOrderAllocation.findMany({ where: { vendorId: po.vendorId, line: { poId: po.salesOrderId } }, include: { line: { select: { sku: true } } } });
  const byId = new Map(allocations.map((a) => [a.id, a]));
  const progress = await progressOf(allocations.map((a) => a.id), tx);
  for (const l of wanted) {
    const a = byId.get(l.allocationId);
    if (!a) throw badRequest('An item is not on this purchase order');
    const left = dispatchableOf(a.qty, progress.get(a.id)!);
    if (l.qty > left) throw badRequest(`${po.number}, ${a.line.sku}: only ${left} left to dispatch`);
  }
  const count = await tx.dispatch.count({ where: { vendorPoId: id } });
  return tx.dispatch.create({
    data: {
      number: `${po.number}-D${count + 1}`,
      vendorPoId: id,
      challanNo: body.challanNo,
      vehicleNo: body.vehicleNo,
      note: body.note,
      createdById: userId,
      lines: { create: wanted.map((l) => ({ allocationId: l.allocationId, qty: l.qty })) },
    },
  });
}

async function attachGeneratedInvoice(dispatch: { id: string; number: string }) {
  try {
    const invoice = await generateDispatchInvoice(dispatch.id);
    return { id: dispatch.id, number: dispatch.number, invoiceFileName: invoice.invoiceFileName };
  } catch (err) {
    console.error(`Could not generate invoice for ${dispatch.number}`, err);
    return { id: dispatch.id, number: dispatch.number, invoiceFileName: null };
  }
}

const batchDispatchSchema = z.object({
  orders: z.array(dispatchSchema.extend({ vendorPoId: z.string().uuid() })).min(1).max(100),
});

/**
 * Dispatch several purchase orders together. Each purchase order becomes its own dispatch,
 * and every dispatch gets a system-generated invoice.
 */
vendorPosRouter.post(
  '/dispatch-batch',
  requireRole('VENDOR', 'ADMIN', 'PURCHASE'),
  validate(batchDispatchSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof batchDispatchSchema>;
    if (new Set(body.orders.map((order) => order.vendorPoId)).size !== body.orders.length) throw badRequest('A purchase order is listed twice');
    const mine = await visibleTo(req);
    const ids = body.orders.map((order) => order.vendorPoId).sort();

    const dispatches = await prisma.$transaction(async (tx) => {
      for (const id of ids) await tx.$queryRaw`SELECT id FROM vendor_pos WHERE id = ${id} FOR UPDATE`;
      const made = [];
      for (const order of body.orders) made.push(await createDispatch(tx, order.vendorPoId, order, req.user!.id, mine));
      return made;
    });

    const result = [];
    for (const dispatch of dispatches) result.push(await attachGeneratedInvoice(dispatch));
    res.status(201).json({ dispatches: result });
  }),
);

vendorPosRouter.post(
  '/:id/dispatches',
  requireRole('VENDOR', 'ADMIN', 'PURCHASE'),
  validate(dispatchSchema),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const body = req.body as z.infer<typeof dispatchSchema>;
    const mine = await visibleTo(req);

    const dispatch = await prisma.$transaction(async (tx) => {
      // lock the PO so two dispatches sent at once cannot both take the same outstanding units
      await tx.$queryRaw`SELECT id FROM vendor_pos WHERE id = ${id} FOR UPDATE`;
      return createDispatch(tx, id, body, req.user!.id, mine);
    });
    res.status(201).json(await attachGeneratedInvoice(dispatch));
  }),
);
