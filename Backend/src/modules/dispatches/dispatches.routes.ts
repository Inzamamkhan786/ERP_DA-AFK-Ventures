import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import express, { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { generateDispatchInvoice, invoicePath, removeDispatchInvoiceFile, saveDispatchInvoice } from '../../shared/dispatch-invoice.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { outstandingOf, progressOf } from '../../shared/fulfilment.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { addWarehouseStock } from '../../shared/warehouse-stock.js';

export const dispatchesRouter = Router();

// staff see every dispatch (the warehouse GRNs them); a vendor login sees only its own
dispatchesRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'WAREHOUSE', 'ACCOUNTS', 'VENDOR'));

/** Extra filter for the caller: nothing for staff, "my vendor's POs" for a vendor login. */
async function visibleTo(req: Request) {
  if (req.user!.role !== 'VENDOR') return {};
  if (!req.user!.vendorId) throw forbidden('This account is not linked to a vendor');
  return { vendorPo: { vendorId: req.user!.vendorId } };
}

dispatchesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const dispatches = await prisma.dispatch.findMany({
      where: await visibleTo(req),
      orderBy: { seq: 'desc' },
      include: {
        vendorPo: { select: { id: true, number: true, vendor: { select: { id: true, name: true } }, salesOrder: { select: { id: true, poNo: true } } } },
        lines: { select: { qty: true } },
        grn: { select: { id: true, number: true, receivedAt: true, lines: { select: { receivedQty: true } } } },
      },
    });
    res.json({
      dispatches: dispatches.map((d) => ({
        id: d.id,
        number: d.number,
        status: d.status,
        challanNo: d.challanNo,
        vehicleNo: d.vehicleNo,
        invoiceFileName: d.invoiceFileName,
        dispatchedAt: d.dispatchedAt,
        purchaseOrder: { id: d.vendorPo.id, number: d.vendorPo.number },
        vendor: d.vendorPo.vendor,
        salesOrder: d.vendorPo.salesOrder,
        lines: d.lines.length,
        units: d.lines.reduce((n, l) => n + l.qty, 0),
        grn: d.grn && { id: d.grn.id, number: d.grn.number, receivedAt: d.grn.receivedAt, units: d.grn.lines.reduce((n, l) => n + l.receivedQty, 0) },
      })),
    });
  }),
);

dispatchesRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const d = await prisma.dispatch.findFirst({
      where: { id: String(req.params.id), ...(await visibleTo(req)) },
      include: {
        vendorPo: { select: { id: true, number: true, vendor: { select: { id: true, name: true, warehouseName: true } }, salesOrder: { select: { id: true, poNo: true } } } },
        lines: { include: { allocation: { include: { line: { select: { sku: true, asin: true, title: true, productId: true } } } } }, orderBy: { allocation: { line: { sku: 'asc' } } } },
        grn: { include: { lines: true } },
      },
    });
    if (!d) throw notFound('Dispatch not found');
    const received = new Map(d.grn?.lines.map((l) => [l.allocationId, l.receivedQty]) ?? []);
    // a sheet without a Title or ASIN column leaves those blank on the line, so fall back to the item in Items
    const productIds = [...new Set(d.lines.map((l) => l.allocation.line.productId).filter((x): x is string => !!x))];
    const names = new Map((await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, asin: true } })).map((p) => [p.id, p]));
    const progress = await progressOf(d.lines.map((l) => l.allocationId));
    res.json({
      dispatch: {
        id: d.id,
        number: d.number,
        status: d.status,
        challanNo: d.challanNo,
        vehicleNo: d.vehicleNo,
        note: d.note,
        invoiceFileName: d.invoiceFileName,
        dispatchedAt: d.dispatchedAt,
        purchaseOrder: { id: d.vendorPo.id, number: d.vendorPo.number },
        vendor: d.vendorPo.vendor,
        salesOrder: d.vendorPo.salesOrder,
        grn: d.grn && { id: d.grn.id, number: d.grn.number, receivedAt: d.grn.receivedAt, note: d.grn.note },
        lines: d.lines.map((l) => {
          const a = l.allocation;
          return {
            allocationId: l.allocationId,
            sku: a.line.sku,
            asin: a.line.asin || (a.line.productId ? names.get(a.line.productId)?.asin : null) || null,
            title: a.line.title || (a.line.productId ? names.get(a.line.productId)?.name : null) || null,
            ordered: a.qty,
            dispatched: l.qty,
            received: received.get(l.allocationId) ?? null,
            outstanding: outstandingOf(a.qty, progress.get(l.allocationId)!),
          };
        }),
      },
    });
  }),
);

/** Attach or replace the invoice file for a dispatch (PDF or image, optional on create). */
dispatchesRouter.post(
  '/:id/invoice',
  requireRole('VENDOR', 'ADMIN', 'PURCHASE'),
  express.raw({ type: '*/*', limit: '10mb' }),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const d = await prisma.dispatch.findFirst({
      where: { id, ...(await visibleTo(req)) },
      select: { id: true, invoiceStoredName: true },
    });
    if (!d) throw notFound('Dispatch not found');
    const fileName = String(req.query.filename ?? 'invoice.pdf');
    const mimeType = typeof req.headers['content-type'] === 'string' && req.headers['content-type'] !== 'application/octet-stream'
      ? req.headers['content-type']
      : undefined;
    const saved = await saveDispatchInvoice(id, fileName, Buffer.isBuffer(req.body) ? req.body : Buffer.from([]), mimeType);
    await removeDispatchInvoiceFile(d.invoiceStoredName);
    await prisma.dispatch.update({
      where: { id },
      data: {
        invoiceFileName: saved.invoiceFileName,
        invoiceStoredName: saved.invoiceStoredName,
        invoiceMimeType: saved.invoiceMimeType,
      },
    });
    res.json({ ok: true, invoiceFileName: saved.invoiceFileName });
  }),
);

/** Download the invoice attached to a dispatch. */
dispatchesRouter.get(
  '/:id/invoice',
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    let d = await prisma.dispatch.findFirst({
      where: { id, ...(await visibleTo(req)) },
      select: { id: true, number: true, invoiceFileName: true, invoiceStoredName: true, invoiceMimeType: true },
    });
    if (!d) throw notFound('Dispatch not found');

    let available = false;
    if (d.invoiceStoredName && d.invoiceFileName) {
      try {
        await access(invoicePath(d.invoiceStoredName));
        available = true;
      } catch {
        available = false;
      }
    }
    // Older dispatches, or a missing file, get the system invoice so every dispatch record can be downloaded.
    // A previously generated invoice is rebuilt so it follows the current tax-invoice format.
    const generatedBefore = d.invoiceFileName === `INV-${d.number}.pdf` && d.invoiceMimeType === 'application/pdf';
    if (!available || generatedBefore) {
      const generated = await generateDispatchInvoice(d.id);
      d = { id: d.id, number: d.number, ...generated };
    }
    if (!d.invoiceStoredName || !d.invoiceFileName) throw notFound('No invoice on this dispatch');

    res.setHeader('Content-Type', d.invoiceMimeType || 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${d.invoiceFileName.replace(/"/g, '')}"`);
    createReadStream(invoicePath(d.invoiceStoredName)).pipe(res);
  }),
);

const grnSchema = z.object({
  note: z.string().trim().max(500).nullish().transform((v) => v || null),
  lines: z.array(z.object({ allocationId: z.string().uuid(), receivedQty: z.number().int().min(0) })).min(1),
});

/**
 * GRN a dispatch: the warehouse records what actually arrived for each item. Anything short goes back to outstanding
 * with the vendor. The PO moves to Partially received, or Received once nothing is outstanding.
 */
dispatchesRouter.post(
  '/:id/grn',
  requireRole('ADMIN', 'WAREHOUSE'),
  validate(grnSchema),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const body = req.body as z.infer<typeof grnSchema>;

    const grn = await prisma.$transaction(async (tx) => {
      const d = await tx.dispatch.findUnique({
        where: { id },
        include: {
          lines: { include: { allocation: { include: { line: { select: { sku: true } } } } } },
          vendorPo: true,
        },
      });
      if (!d) throw notFound('Dispatch not found');
      // only one GRN per dispatch, even if two people submit at once
      const claimed = await tx.dispatch.updateMany({ where: { id, status: 'IN_TRANSIT' }, data: { status: 'RECEIVED' } });
      if (!claimed.count) throw conflict('This dispatch has already been received');

      const given = new Map(body.lines.map((l) => [l.allocationId, l.receivedQty]));
      for (const key of given.keys()) if (!d.lines.some((l) => l.allocationId === key)) throw badRequest('An item is not on this dispatch');
      const lines = d.lines.map((l) => {
        const qty = given.get(l.allocationId);
        if (qty === undefined) throw badRequest(`${l.allocation.line.sku}: enter the quantity received`);
        if (qty > l.qty) throw badRequest(`${l.allocation.line.sku}: received ${qty} is more than the ${l.qty} dispatched`);
        return { allocationId: l.allocationId, receivedQty: qty, productId: l.allocation.productId };
      });

      const created = await tx.grn.create({
        data: {
          number: d.number.replace(/-D(\d+)$/, '-G$1'),
          dispatchId: id,
          note: body.note,
          createdById: req.user!.id,
          lines: { create: lines.map(({ allocationId, receivedQty }) => ({ allocationId, receivedQty })) },
        },
      });

      // Received goods become free stock at AFK warehouse until a Cocoblue SO reserves them at segregation
      for (const line of lines) {
        await addWarehouseStock(tx, line.productId, line.receivedQty);
      }

      // the PO's state follows from what has been received across all its dispatches
      const allocations = await tx.purchaseOrderAllocation.findMany({ where: { vendorId: d.vendorPo.vendorId, line: { poId: d.vendorPo.salesOrderId } }, select: { id: true, qty: true } });
      const progress = await progressOf(allocations.map((a) => a.id), tx);
      const left = allocations.reduce((n, a) => n + outstandingOf(a.qty, progress.get(a.id)!), 0);
      const any = allocations.some((a) => progress.get(a.id)!.received > 0);
      await tx.vendorPo.update({ where: { id: d.vendorPoId }, data: { status: left === 0 ? 'RECEIVED' : any ? 'PART_RECEIVED' : 'ACCEPTED' } });
      return created;
    });
    res.status(201).json({ id: grn.id, number: grn.number });
  }),
);
