import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import {
  dfDocumentPath,
  round2,
  writeChallanPdf,
} from '../../shared/df-documents.js';
import { selfShippedRouter } from './self-shipped.routes.js';
import { challanReadyToInvoice, invoiceableQty } from './self-shipped-verify.js';

export const dfRouter = Router();

dfRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS', 'VENDOR'));
dfRouter.use('/self-shipped', selfShippedRouter);

const STAFF_WRITERS = ['ADMIN', 'PURCHASE', 'ACCOUNTS'] as const;

async function ownVendorId(req: Request) {
  if (req.user!.role !== 'VENDOR') return null;
  const me = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { vendorId: true } });
  if (!me?.vendorId) throw forbidden('This account is not linked to a vendor');
  return me.vendorId;
}

function vendorFilter(own: string | null, requested: unknown) {
  if (own) return { vendorId: own };
  return typeof requested === 'string' && requested ? { vendorId: requested } : {};
}

const utcDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const dateOnly = (date: Date) => date.toISOString().slice(0, 10);
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

function vendorName(vendor: { name: string; warehouseName: string | null }) {
  return vendor.warehouseName || vendor.name;
}

function initials(name: string) {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return 'DF';
  if (words.length === 1) return words[0]!.slice(0, 2);
  return words.slice(0, 2).map((word) => word[0]).join('');
}

const gstOf = (value: unknown) => (value === null || value === undefined ? 5 : Number(value));

/** Self-Shipped challans, and Centralised ones the warehouse has accepted. */
const isChallan = { OR: [{ model: 'SELF_SHIPPED' }, { receivedAt: { not: null }, status: 'CONFIRMED' }] };

/** What the vendor is billed for: on a Centralised challan, only the units the warehouse received. */
function billable(line: { qty: number; receivedQty: number | null; rate: unknown; amount: unknown }) {
  if (line.receivedQty === null) return { qty: line.qty, amount: Number(line.amount) };
  return { qty: line.receivedQty, amount: round2(line.receivedQty * Number(line.rate)) };
}

function masterSkuOf(product: { sku: string; masterSku: string | null; styleId: string | null }) {
  if (product.styleId) return product.styleId;
  if (product.masterSku && product.masterSku !== product.sku) return product.masterSku;
  const dash = product.sku.lastIndexOf('-');
  return dash > 0 ? product.sku.slice(0, dash) : product.sku;
}

async function challanPdf(id: string) {
  const challan = await prisma.dfChallan.findUnique({
    where: { id },
    include: { vendor: true, lines: { orderBy: { masterSku: 'asc' } } },
  });
  if (!challan) throw notFound('Challan not found');
  return writeChallanPdf({
    id: challan.id,
    number: challan.number,
    challanDate: challan.challanDate,
    brand: challan.brand,
    vendorName: vendorName(challan.vendor),
    gstin: challan.vendor.gstin,
    address: challan.vendor.address,
    selfShipped: challan.model === 'SELF_SHIPPED',
    phone: challan.vendor.phone,
    sealFile: challan.sealStoredName ? path.join(path.dirname(dfDocumentPath('x')), 'self-shipped', path.basename(challan.sealStoredName)) : null,
    signatureFile: challan.signatureStoredName ? path.join(path.dirname(dfDocumentPath('x')), 'self-shipped', path.basename(challan.signatureStoredName)) : null,
    gstPercent: gstOf(challan.vendor.gstPercent),
    // A Centralised challan shows the quantity the warehouse accepted.
    lines: challan.lines
      .map((line) => ({ masterSku: line.masterSku, asin: line.asin, rate: Number(line.rate), ...billable(line) }))
      .filter((line) => line.qty > 0),
  });
}

async function sendPdf(res: Parameters<Parameters<typeof asyncHandler>[0]>[1], stored: string, fileName: string) {
  await access(dfDocumentPath(stored));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/"/g, '')}"`);
  createReadStream(dfDocumentPath(stored)).pipe(res);
}

dfRouter.get(
  '/vendors',
  requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS'),
  asyncHandler(async (_req, res) => {
    const vendors = await prisma.vendor.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, warehouseName: true },
    });
    res.json({ vendors: vendors.map((vendor) => ({ id: vendor.id, name: vendorName(vendor) })) });
  }),
);

/** Master SKU as shown on the Master SKUs page, so a search for it finds every SKU under it. */
function catalogMasterSku(product: { sku: string; masterSku: string | null }) {
  if (product.masterSku) return product.masterSku;
  const dash = product.sku.lastIndexOf('-');
  return dash > 0 ? product.sku.slice(0, dash) : product.sku;
}

/**
 * Items this vendor supplies, with the vendor's Wh TP.
 * `by=sku` returns every SKU separately for challan creation. Otherwise items are grouped by style.
 */
dfRouter.get(
  '/items',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const vendorId = own ?? (typeof req.query.vendorId === 'string' ? req.query.vendorId : '');
    if (!vendorId) throw badRequest('Choose a vendor');
    const links = await prisma.productVendor.findMany({
      where: { vendorId },
      include: { product: { select: { id: true, sku: true, asin: true, masterSku: true, styleId: true, name: true, brand: true, size: true } } },
      orderBy: { product: { sku: 'asc' } },
    });

    if (req.query.by === 'sku') {
      res.json({
        items: links.map((link) => ({
          sku: link.product.sku,
          masterSku: catalogMasterSku(link.product),
          styleId: link.product.styleId,
          size: link.product.size,
          asin: link.product.asin,
          name: link.product.name,
          brand: link.product.brand,
          rate: link.whRate === null ? null : Number(link.whRate),
          productId: link.product.id,
        })),
      });
      return;
    }

    const groups = new Map<string, { masterSku: string; asin: string | null; name: string | null; brand: string | null; rate: number | null; productId: string }>();
    for (const link of links) {
      const masterSku = masterSkuOf(link.product);
      if (groups.has(masterSku)) continue;
      groups.set(masterSku, {
        masterSku,
        asin: link.product.asin,
        name: link.product.name,
        brand: link.product.brand,
        rate: link.whRate === null ? null : Number(link.whRate),
        productId: link.product.id,
      });
    }
    res.json({ items: [...groups.values()] });
  }),
);

dfRouter.get(
  '/challans',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const challans = await prisma.dfChallan.findMany({
      where: { ...vendorFilter(own, req.query.vendorId), ...isChallan },
      orderBy: [{ challanDate: 'desc' }, { seq: 'desc' }],
      include: {
        vendor: { select: { id: true, name: true, warehouseName: true, gstPercent: true } },
        invoice: { select: { id: true, number: true } },
        lines: { orderBy: { masterSku: 'asc' } },
        manifestLines: { select: { orderId: true }, orderBy: { orderId: 'asc' } },
      },
    });
    res.json({
      challans: challans.map((challan) => {
        const taxable = round2(challan.lines.reduce((sum, line) => sum + Number(line.amount), 0));
        const gst = round2((taxable * gstOf(challan.vendor.gstPercent)) / 100);
        return {
          id: challan.id,
          number: challan.number,
          challanDate: dateOnly(challan.challanDate),
          status: challan.status,
          brand: challan.brand,
          vendor: { id: challan.vendor.id, name: vendorName(challan.vendor) },
          invoice: challan.invoice,
          units: challan.lines.reduce((sum, line) => sum + line.qty, 0),
          taxable,
          gst,
          total: round2(taxable + gst),
          lines: challan.lines.map((line) => ({
            id: line.id,
            masterSku: line.masterSku,
            asin: line.asin,
            qty: line.qty,
            rate: Number(line.rate),
            amount: Number(line.amount),
          })),
          model: challan.model,
          invoiceTraceNumber: challan.invoiceTraceNumber,
          uploadedInvoiceFileName: challan.uploadedInvoiceFileName,
          sealFileName: challan.sealFileName,
          orderIds: [...new Set(challan.manifestLines.map((line) => line.orderId))],
          fromManifest: challan.manifestLines.length > 0,
        };
      }),
    });
  }),
);

const challanSchema = z.object({
  challanDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the challan date'),
  number: z.string().trim().max(40).optional(),
  brand: z.string().trim().max(80).optional(),
  lines: z.array(z.object({
    sku: z.string().trim().min(1).optional(),
    masterSku: z.string().trim().min(1).optional(),
    qty: z.number().int().positive('Quantity must be at least 1'),
  }).refine((line) => line.sku || line.masterSku, 'Choose an item')).min(1, 'Add at least one item'),
});

/** The vendor creates the daily challan. It is confirmed on creation because the pickup boy has confirmed the pickup. */
dfRouter.post(
  '/challans',
  requireRole('VENDOR'),
  validate(challanSchema),
  asyncHandler(async (req, res) => {
    const vendorId = await ownVendorId(req);
    if (!vendorId) throw forbidden('Only the vendor can create a challan');
    const body = req.body as z.infer<typeof challanSchema>;
    if (body.challanDate > todayIst()) throw badRequest('The challan date cannot be in the future');

    const vendor = await prisma.vendor.findUniqueOrThrow({ where: { id: vendorId } });
    const links = await prisma.productVendor.findMany({
      where: { vendorId },
      include: { product: { select: { id: true, sku: true, asin: true, masterSku: true, styleId: true, brand: true } } },
    });
    const bySku = new Map<string, { productId: string; asin: string | null; rate: number | null; particular: string }>();
    const byStyle = new Map<string, { productId: string; asin: string | null; rate: number | null; particular: string }>();
    for (const link of links) {
      const item = {
        productId: link.product.id,
        asin: link.product.asin,
        rate: link.whRate === null ? null : Number(link.whRate),
        particular: link.product.sku,
      };
      bySku.set(link.product.sku, item);
      const style = masterSkuOf(link.product);
      if (!byStyle.has(style)) byStyle.set(style, { ...item, particular: style });
    }

    const merged = new Map<string, { qty: number; item: { productId: string; asin: string | null; rate: number | null; particular: string } | undefined }>();
    for (const line of body.lines) {
      const key = line.sku ?? line.masterSku!;
      const item = line.sku ? bySku.get(line.sku) : byStyle.get(line.masterSku!);
      const current = merged.get(key);
      merged.set(key, { qty: (current?.qty ?? 0) + line.qty, item });
    }
    const lines = [...merged.entries()].map(([key, { qty, item }]) => {
      if (!item) throw badRequest(`${key} is not one of your items`);
      if (item.rate === null) throw badRequest(`${key} has no Wh TP. Ask AFK to add its price.`);
      return {
        productId: item.productId,
        masterSku: item.particular,
        asin: item.asin,
        qty,
        rate: item.rate,
        amount: round2(qty * item.rate),
      };
    });

    const count = await prisma.dfChallan.count({ where: { vendorId } });
    const number = body.number || `${initials(vendorName(vendor))}${count + 1}`;
    const duplicate = await prisma.dfChallan.findUnique({ where: { vendorId_number: { vendorId, number } } });
    if (duplicate) throw badRequest(`Challan ${number} already exists`);
    const brand = body.brand || links.find((link) => link.product.brand)?.product.brand || null;

    const challan = await prisma.dfChallan.create({
      data: {
        number,
        vendorId,
        challanDate: utcDate(body.challanDate),
        brand,
        status: 'CONFIRMED',
        createdById: req.user!.id,
        lines: { create: lines },
      },
    });
    res.status(201).json({ id: challan.id, number: challan.number, status: challan.status });
  }),
);

dfRouter.get(
  '/challans/:id/pdf',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const challan = await prisma.dfChallan.findFirst({
      where: { id: String(req.params.id), ...(own ? { vendorId: own } : {}) },
      select: { id: true, number: true, model: true, status: true, receivedAt: true, sealStoredName: true, signatureStoredName: true },
    });
    if (!challan) throw notFound('Challan not found');
    if (challan.model === 'CENTRALISED' && (!challan.receivedAt || challan.status === 'NOT_RECEIVED')) {
      throw badRequest('The AFK warehouse has to accept the quantity first.');
    }
    if (!challan.sealStoredName && !challan.signatureStoredName) throw badRequest('Upload the seal or signature for this challan first. The challan can be downloaded after that.');
    const stored = await challanPdf(challan.id);
    await sendPdf(res, stored, `Challan-${challan.number}.pdf`);
  }),
);

/** Challans billed on the same uploaded invoice carry the same invoice ID. */
function byInvoice<T extends { id: string; invoiceTraceNumber: string | null }>(challans: T[]) {
  const groups = new Map<string, T[]>();
  for (const challan of challans) {
    const key = challan.invoiceTraceNumber ?? challan.id;
    groups.set(key, [...(groups.get(key) ?? []), challan]);
  }
  return [...groups.values()];
}

function totalsOf(challans: { lines: Parameters<typeof billable>[0][] }[], gstPercent: unknown) {
  const billed = challans.flatMap((challan) => challan.lines.map(billable));
  const taxable = round2(billed.reduce((sum, line) => sum + line.amount, 0));
  return { units: billed.reduce((sum, line) => sum + line.qty, 0), total: round2(taxable + (taxable * gstOf(gstPercent)) / 100) };
}

/** The invoices vendors uploaded from their own books, each with its unique invoice ID. */
dfRouter.get(
  '/invoices',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const invoices = await prisma.dfUploadedInvoice.findMany({
      where: vendorFilter(own, req.query.vendorId),
      orderBy: { uploadedAt: 'desc' },
      include: {
        vendor: { select: { id: true, name: true, warehouseName: true } },
        challans: {
          include: { challan: { select: { id: true, number: true, model: true, challanDate: true } } },
          orderBy: { challan: { number: 'asc' } },
        },
      },
    });
    res.json({
      invoices: invoices.map((invoice) => ({
        challanId: invoice.challans[0]?.challan.id ?? invoice.id,
        challanNumbers: invoice.challans.map((row) => row.challan.number),
        challans: invoice.challans.map((row) => ({
          id: row.challan.id,
          number: row.challan.number,
          model: row.challan.model,
          challanDate: dateOnly(row.challan.challanDate),
        })),
        models: [...new Set(invoice.challans.map((row) => row.challan.model))],
        traceNumber: invoice.traceNumber,
        fileName: invoice.fileName,
        uploadedAt: invoice.uploadedAt,
        vendor: { id: invoice.vendor.id, name: vendorName(invoice.vendor) },
        units: invoice.units,
        total: Number(invoice.total),
      })),
    });
  }),
);

/** The vendor's challans that are ready to be invoiced. */
dfRouter.get(
  '/invoices/waiting',
  requireRole('VENDOR'),
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const challans = (await prisma.dfChallan.findMany({
      where: { vendorId: own!, invoiceId: null, AND: [isChallan, { OR: [{ sealStoredName: { not: null } }, { signatureStoredName: { not: null } }] }] },
      orderBy: [{ challanDate: 'asc' }, { seq: 'asc' }],
      include: {
        vendor: { select: { gstPercent: true, name: true, warehouseName: true, gstin: true, address: true } },
        lines: { orderBy: { masterSku: 'asc' } },
        manifestLines: { select: { id: true, orderId: true, sku: true, asin: true, qty: true, trackingId: true, verifiedQty: true, invoicedQty: true, verifyRemark: true, invoiceId: true, rate: true }, orderBy: { orderId: 'asc' } },
      },
    })).filter((challan) => {
      if (challan.model === 'SELF_SHIPPED' && challan.manifestLines.length) {
        return challanReadyToInvoice(challan.manifestLines);
      }
      return !challan.uploadedInvoiceStoredName;
    });
    const skus = [...new Set(challans.flatMap((challan) => challan.lines.map((line) => line.masterSku)))];
    const products = skus.length
      ? await prisma.product.findMany({ where: { sku: { in: skus } }, select: { sku: true, name: true, asin: true } })
      : [];
    const bySku = new Map(products.map((product) => [product.sku, product]));
    res.json({
      gstPercent: gstOf(challans[0]?.vendor.gstPercent),
      challans: challans.map((challan) => {
        const gstPercent = gstOf(challan.vendor.gstPercent);
        const verifiedLines = challan.model === 'SELF_SHIPPED' && challan.manifestLines.length
          ? [...challan.manifestLines.reduce((groups, line) => {
              const qty = invoiceableQty(line);
              if (qty < 1 || line.rate === null) return groups;
              const current = groups.get(line.sku);
              if (current) {
                current.qty += qty;
                current.amount = round2(current.amount + qty * Number(line.rate));
              } else {
                groups.set(line.sku, {
                  id: line.id,
                  sku: line.sku,
                  asin: line.asin,
                  name: bySku.get(line.sku)?.name ?? null,
                  qty,
                  sentQty: line.qty,
                  receivedQty: null,
                  rate: Number(line.rate),
                  amount: round2(qty * Number(line.rate)),
                });
              }
              return groups;
            }, new Map<string, { id: string; sku: string; asin: string | null; name: string | null; qty: number; sentQty: number; receivedQty: null; rate: number; amount: number }>()).values()]
          : null;
        const lines = verifiedLines ?? challan.lines.map((line) => {
          const billed = billable(line);
          const product = bySku.get(line.masterSku);
          return {
            id: line.id,
            sku: line.masterSku,
            asin: line.asin || product?.asin || null,
            name: product?.name ?? null,
            qty: billed.qty,
            sentQty: line.qty,
            receivedQty: line.receivedQty,
            rate: Number(line.rate),
            amount: billed.amount,
          };
        }).filter((line) => line.qty > 0);
        const taxable = round2(lines.reduce((sum, line) => sum + line.amount, 0));
        const gst = round2((taxable * gstPercent) / 100);
        return {
          id: challan.id,
          number: challan.number,
          challanDate: dateOnly(challan.challanDate),
          model: challan.model,
          brand: challan.brand,
          vendor: {
            name: vendorName(challan.vendor),
            gstin: challan.vendor.gstin,
            address: challan.vendor.address,
          },
          gstPercent,
          taxable,
          gst,
          units: lines.reduce((sum, line) => sum + line.qty, 0),
          total: round2(taxable + gst),
          lines,
          orders: challan.manifestLines.map((line) => ({
            orderId: line.orderId,
            sku: line.sku,
            asin: line.asin,
            qty: line.qty,
            trackingId: line.trackingId,
            verifiedQty: line.verifiedQty,
            invoiceableQty: invoiceableQty(line),
            verifyRemark: line.verifyRemark,
            invoiceId: line.invoiceId,
          })),
        };
      }),
    });
  }),
);

const returnSchema = z.object({
  vendorId: z.string().uuid(),
  returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  orderId: z.string().trim().max(80).optional(),
  masterSku: z.string().trim().min(1),
  qty: z.number().int().positive(),
  note: z.string().trim().max(300).optional(),
});

dfRouter.get(
  '/returns',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const returns = await prisma.dfReturn.findMany({
      // Only damaged returns are tracked.
      where: { ...vendorFilter(own, req.query.vendorId), condition: 'DAMAGED' },
      orderBy: [{ returnDate: 'desc' }, { seq: 'desc' }],
      include: { vendor: { select: { id: true, name: true, warehouseName: true, gstPercent: true } } },
    });
    res.json({
      returns: returns.map((row) => {
        const taxable = round2(row.qty * Number(row.rate));
        const amount = round2(taxable * (1 + gstOf(row.vendor.gstPercent) / 100));
        return {
          id: row.id,
          number: row.number,
          returnDate: dateOnly(row.returnDate),
          orderId: row.orderId,
          masterSku: row.masterSku,
          asin: row.asin,
          qty: row.qty,
          rate: Number(row.rate),
          amount,
          status: row.status,
          note: row.note,
          settledAt: row.settledAt,
          deduction: amount,
          vendor: { id: row.vendor.id, name: vendorName(row.vendor) },
        };
      }),
    });
  }),
);

/** AFK records a customer return. Every return first reaches the Cocoblue warehouse. */
dfRouter.post(
  '/returns',
  requireRole(...STAFF_WRITERS),
  validate(returnSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof returnSchema>;
    const link = await prisma.productVendor.findMany({
      where: { vendorId: body.vendorId },
      include: { product: { select: { sku: true, asin: true, masterSku: true, styleId: true } } },
    });
    const match = link.find((row) => masterSkuOf(row.product) === body.masterSku || row.product.sku === body.masterSku);
    if (!match) throw badRequest(`${body.masterSku} is not an item of this vendor`);
    if (match.whRate === null) throw badRequest(`${body.masterSku} has no Wh TP`);
    const last = await prisma.dfReturn.findFirst({ orderBy: { seq: 'desc' }, select: { seq: true } });
    const created = await prisma.dfReturn.create({
      data: {
        number: `DFR-${(last?.seq ?? 0) + 1}`,
        vendorId: body.vendorId,
        returnDate: utcDate(body.returnDate),
        orderId: body.orderId || null,
        masterSku: masterSkuOf(match.product),
        asin: match.product.asin,
        qty: body.qty,
        rate: match.whRate,
        condition: 'DAMAGED',
        status: 'AT_AFK_WAREHOUSE',
        note: body.note || null,
        createdById: req.user!.id,
      },
    });
    res.status(201).json({ id: created.id, number: created.number });
  }),
);

/** Damaged return moves from the AFK warehouse to the vendor. */
dfRouter.post(
  '/returns/:id/send-to-vendor',
  requireRole(...STAFF_WRITERS),
  asyncHandler(async (req, res) => {
    const row = await prisma.dfReturn.findUnique({ where: { id: String(req.params.id) } });
    if (!row) throw notFound('Return not found');
    if (row.condition !== 'DAMAGED') throw notFound('Return not found');
    if (row.status === 'RETURNED_TO_VENDOR') throw badRequest('This return has already gone to the vendor');
    await prisma.dfReturn.update({ where: { id: row.id }, data: { status: 'RETURNED_TO_VENDOR' } });
    res.json({ ok: true });
  }),
);

const sum = <T>(rows: T[], value: (row: T) => number) => round2(rows.reduce((total, row) => total + value(row), 0));

/**
 * Payments are tracked invoice by invoice. A damaged return is a credit for AFK:
 * it is adjusted against the next invoice paid, and what does not fit waits for the one after.
 */
async function paymentSummary(vendorId?: string, db: Prisma.TransactionClient = prisma) {
  const where = vendorId ? { vendorId } : {};
  const person = { select: { id: true, name: true, warehouseName: true, gstPercent: true } };
  const [challans, returns, payments, uploadedInvoices] = await Promise.all([
    db.dfChallan.findMany({
      where: { ...where, ...isChallan },
      orderBy: [{ uploadedInvoiceAt: 'asc' }, { seq: 'asc' }],
      include: { lines: true, manifestLines: { select: { qty: true, verifiedQty: true, invoicedQty: true, rate: true } }, vendor: person },
    }),
    db.dfReturn.findMany({ where: { ...where, condition: 'DAMAGED' }, include: { vendor: person } }),
    db.dfPayment.findMany({ where, orderBy: { paidAt: 'desc' }, include: { vendor: person } }),
    db.dfUploadedInvoice.findMany({
      where,
      orderBy: { uploadedAt: 'asc' },
      include: { vendor: person, challans: { include: { challan: { select: { id: true, number: true, model: true } } } } },
    }),
  ]);

  const today = Date.parse(todayIst());
  const invoices = uploadedInvoices.map((invoice) => {
    const total = Number(invoice.total);
    const own = payments.filter((payment) => payment.invoiceTraceNumber === invoice.traceNumber);
    const paid = sum(own, (payment) => Number(payment.amount));
    const deducted = sum(own, (payment) => Number(payment.deduction));
    const balance = Math.max(0, round2(total - paid - deducted));
    const uploaded = invoice.uploadedAt.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    return {
      traceNumber: invoice.traceNumber,
      vendor: { id: invoice.vendor.id, name: vendorName(invoice.vendor) },
      challanId: invoice.challans[0]?.challan.id ?? invoice.id,
      fileName: invoice.fileName,
      challanNumbers: invoice.challans.map((row) => row.challan.number),
      models: [...new Set(invoice.challans.map((row) => row.challan.model))],
      uploadedAt: invoice.uploadedAt,
      ageDays: Math.max(0, Math.round((today - Date.parse(uploaded)) / 86_400_000)),
      total,
      paid,
      deducted,
      balance,
      status: balance === 0 ? 'PAID' : paid + deducted > 0 ? 'PARTLY_PAID' : 'UNPAID',
    };
  });

  const vendors = new Map([...challans, ...returns, ...payments].map((row) => [row.vendorId, row.vendor]));
  const rows = [...vendors].map(([id, vendor]) => {
    const own = invoices.filter((invoice) => invoice.vendor.id === id);
    const damaged = sum(returns.filter((row) => row.vendorId === id), (row) =>
      round2(row.qty * Number(row.rate) * (1 + gstOf(row.vendor.gstPercent) / 100)));
    const vendorPayments = payments.filter((payment) => payment.vendorId === id);
    return {
      vendor: { id, name: vendorName(vendor) },
      invoiced: sum(own, (invoice) => invoice.total),
      paid: sum(vendorPayments, (payment) => Number(payment.amount)),
      deducted: sum(vendorPayments, (payment) => Number(payment.deduction)),
      outstanding: sum(own, (invoice) => invoice.balance),
      toDeduct: Math.max(0, round2(damaged - sum(vendorPayments, (payment) => Number(payment.deduction)))),
      notInvoiced: sum(challans.filter((challan) => challan.vendorId === id && !challan.invoiceId
        && (challan.sealStoredName || challan.signatureStoredName)), (challan) => {
        if (challan.model === 'SELF_SHIPPED' && challan.manifestLines.length) {
          if (!challanReadyToInvoice(challan.manifestLines)) return 0;
          const taxable = round2(challan.manifestLines.reduce((total, line) => total + invoiceableQty(line) * Number(line.rate ?? 0), 0));
          return round2(taxable + (taxable * gstOf(vendor.gstPercent)) / 100);
        }
        return challan.uploadedInvoiceStoredName ? 0 : totalsOf([challan], vendor.gstPercent).total;
      }),
    };
  });

  return {
    rows,
    // Oldest first, so the invoice waiting longest is at the top.
    invoices,
    payments: payments.map((payment) => ({
      id: payment.id,
      vendor: { id: payment.vendor.id, name: vendorName(payment.vendor) },
      invoiceTraceNumber: payment.invoiceTraceNumber,
      amount: Number(payment.amount),
      deduction: Number(payment.deduction),
      utr: payment.utr,
      paidAt: payment.paidAt,
      note: payment.note,
    })),
  };
}

dfRouter.get(
  '/payments',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const vendorId = own ?? (typeof req.query.vendorId === 'string' && req.query.vendorId ? req.query.vendorId : undefined);
    res.json(await paymentSummary(vendorId));
  }),
);

const paymentSchema = z.object({
  invoiceTraceNumber: z.string().trim().min(1),
  amount: z.number().min(0),
  utr: z.string().trim().max(80).optional(),
  note: z.string().trim().max(300).optional(),
});

dfRouter.post(
  '/payments',
  requireRole('ACCOUNTS'),
  validate(paymentSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof paymentSchema>;
    const amount = round2(body.amount);
    // Serializable, so two people cannot pay the same balance at once.
    const result = await prisma.$transaction(async (tx) => {
      const uploaded = await tx.dfUploadedInvoice.findFirst({ where: { traceNumber: body.invoiceTraceNumber }, select: { vendorId: true } });
      if (!uploaded) throw notFound('Invoice not found');
      const summary = await paymentSummary(uploaded.vendorId, tx);
      const invoice = summary.invoices.find((row) => row.traceNumber === body.invoiceTraceNumber);
      if (!invoice) throw notFound('Invoice not found');
      if (invoice.balance === 0) throw badRequest('This invoice is already fully paid.');
      const deduction = Math.min(summary.rows[0]!.toDeduct, invoice.balance);
      const payable = round2(invoice.balance - deduction);
      if (amount > payable) throw badRequest(`The most that can be paid on this invoice is ${payable.toFixed(2)}.`);
      if (amount === 0 && payable > 0) throw badRequest('Enter the amount paid.');
      if (amount > 0 && !body.utr) throw badRequest('Enter the UTR.');
      await tx.dfPayment.create({
        data: {
          vendorId: uploaded.vendorId,
          invoiceTraceNumber: invoice.traceNumber,
          amount,
          deduction,
          utr: body.utr || 'Adjusted',
          note: body.note || null,
          createdById: req.user!.id,
        },
      });
      await settleReturns(uploaded.vendorId, tx);
      return { balance: round2(payable - amount) };
    }, { isolationLevel: 'Serializable' });
    res.status(201).json(result);
  }),
);

/** Marks damaged returns, oldest first, as settled once the deductions cover them. */
async function settleReturns(vendorId: string, db: Prisma.TransactionClient) {
  const [returns, deducted] = await Promise.all([
    db.dfReturn.findMany({
      where: { vendorId, condition: 'DAMAGED' },
      orderBy: [{ returnDate: 'asc' }, { seq: 'asc' }],
      include: { vendor: { select: { gstPercent: true } } },
    }),
    db.dfPayment.aggregate({ where: { vendorId }, _sum: { deduction: true } }),
  ]);
  let left = Number(deducted._sum.deduction ?? 0);
  const covered: string[] = [];
  for (const row of returns) {
    left = round2(left - round2(row.qty * Number(row.rate) * (1 + gstOf(row.vendor.gstPercent) / 100)));
    if (left < 0) break;
    if (!row.settledAt) covered.push(row.id);
  }
  if (covered.length) await db.dfReturn.updateMany({ where: { id: { in: covered } }, data: { settledAt: new Date() } });
}

dfRouter.get(
  '/overview',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const where = own ? { vendorId: own } : {};
    const [challans, invoices, returns, summary] = await Promise.all([
      prisma.dfChallan.count({ where: { ...where, ...isChallan } }),
      prisma.dfUploadedInvoice.count({ where }),
      prisma.dfReturn.count({ where: { ...where, condition: 'DAMAGED' } }),
      paymentSummary(own ?? undefined),
    ]);
    res.json({
      challans,
      invoices,
      returns,
      invoiced: sum(summary.rows, (row) => row.invoiced),
      paid: sum(summary.rows, (row) => row.paid),
      outstanding: sum(summary.rows, (row) => row.outstanding),
    });
  }),
);
