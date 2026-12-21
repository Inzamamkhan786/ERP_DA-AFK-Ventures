import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import {
  challanRange,
  dfDocumentPath,
  periodText,
  round2,
  writeChallanPdf,
  writeDfInvoicePdf,
  type InvoiceLine,
} from '../../shared/df-documents.js';

export const dfRouter = Router();

dfRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS', 'VENDOR'));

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

/** Saturday that ends the Sunday-to-Saturday week containing this date. */
function weekEndOf(date: Date) {
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = end.getUTCDay();
  end.setUTCDate(end.getUTCDate() + ((6 - day + 7) % 7));
  return end;
}

function weekStartOf(end: Date) {
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 6);
  return start;
}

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

function masterSkuOf(product: { sku: string; masterSku: string | null; styleId: string | null }) {
  if (product.styleId) return product.styleId;
  if (product.masterSku && product.masterSku !== product.sku) return product.masterSku;
  const dash = product.sku.lastIndexOf('-');
  return dash > 0 ? product.sku.slice(0, dash) : product.sku;
}

function descriptionOf(category: string | null, name: string | null) {
  const text = (name ?? '').toLowerCase();
  if (/\bshort kurti\b|\bshort top\b/.test(text)) return 'Short Kurti and Top';
  if (/\bkurti\b/.test(text)) return /\bset\b/.test(text) ? 'Kurti Set' : 'Kurti';
  if (/\bkurta\b/.test(text)) return /\bset\b/.test(text) ? 'Kurta Set' : 'Kurta';
  if (category && category.toLowerCase() !== 'clothing') return category;
  return category || 'Ready Made Garments';
}

async function hsnFor(skus: string[]) {
  if (!skus.length) return new Map<string, string>();
  const products = await prisma.product.findMany({
    where: { OR: [{ masterSku: { in: skus } }, { styleId: { in: skus } }, { sku: { in: skus } }] },
    select: { id: true, sku: true, masterSku: true, styleId: true },
  });
  const lines = await prisma.purchaseOrderLine.findMany({
    where: { productId: { in: products.map((product) => product.id) }, hsn: { not: null } },
    select: { productId: true, hsn: true },
  });
  const byProduct = new Map(lines.map((line) => [line.productId!, line.hsn!]));
  const result = new Map<string, string>();
  for (const product of products) {
    const hsn = byProduct.get(product.id);
    if (!hsn) continue;
    result.set(product.sku, hsn);
    if (product.masterSku && !result.has(product.masterSku)) result.set(product.masterSku, hsn);
    if (product.styleId && !result.has(product.styleId)) result.set(product.styleId, hsn);
  }
  return result;
}

/**
 * Creates the Saturday invoice for every Sunday-to-Saturday week that has ended and has challans
 * not yet on an invoice. Challans added later to a week that already has an invoice join that invoice.
 */
export async function generateDueDfInvoices(vendorId?: string) {
  const today = utcDate(todayIst());
  const pending = await prisma.dfChallan.findMany({
    where: { invoiceId: null, status: 'CONFIRMED', ...(vendorId ? { vendorId } : {}) },
    select: { id: true, vendorId: true, challanDate: true },
    orderBy: { challanDate: 'asc' },
  });
  const groups = new Map<string, { vendorId: string; end: Date; ids: string[] }>();
  for (const challan of pending) {
    const end = weekEndOf(challan.challanDate);
    if (end > today) continue;
    const key = `${challan.vendorId}:${dateOnly(end)}`;
    const group = groups.get(key) ?? { vendorId: challan.vendorId, end, ids: [] };
    group.ids.push(challan.id);
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    await prisma.$transaction(async (tx) => {
      let invoice = await tx.dfInvoice.findUnique({
        where: { vendorId_periodEnd: { vendorId: group.vendorId, periodEnd: group.end } },
      });
      if (!invoice) {
        const last = await tx.dfInvoice.findFirst({ orderBy: { seq: 'desc' }, select: { seq: true } });
        invoice = await tx.dfInvoice.create({
          data: {
            number: String((last?.seq ?? 0) + 1),
            vendorId: group.vendorId,
            periodStart: weekStartOf(group.end),
            periodEnd: group.end,
            invoiceDate: group.end,
          },
        });
      }
      await tx.dfChallan.updateMany({
        where: { id: { in: group.ids }, invoiceId: null },
        data: { invoiceId: invoice.id },
      });
    });
  }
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
    gstPercent: gstOf(challan.vendor.gstPercent),
    lines: challan.lines.map((line) => ({
      masterSku: line.masterSku,
      asin: line.asin,
      qty: line.qty,
      rate: Number(line.rate),
      amount: Number(line.amount),
    })),
  });
}

async function invoicePdf(id: string) {
  const invoice = await prisma.dfInvoice.findUnique({
    where: { id },
    include: {
      vendor: true,
      challans: { orderBy: [{ challanDate: 'asc' }, { seq: 'asc' }], include: { lines: true } },
    },
  });
  if (!invoice) throw notFound('Invoice not found');
  const gstPercent = gstOf(invoice.vendor.gstPercent);
  const skus = [...new Set(invoice.challans.flatMap((challan) => challan.lines.map((line) => line.masterSku)))];
  const [hsn, products] = await Promise.all([
    hsnFor(skus),
    prisma.product.findMany({
      where: { OR: [{ masterSku: { in: skus } }, { styleId: { in: skus } }, { sku: { in: skus } }] },
      select: { sku: true, masterSku: true, styleId: true, category: true, name: true },
    }),
  ]);
  const productBySku = new Map<string, { category: string | null; name: string | null }>();
  for (const product of products) {
    productBySku.set(product.sku, product);
    if (product.masterSku && !productBySku.has(product.masterSku)) productBySku.set(product.masterSku, product);
    if (product.styleId && !productBySku.has(product.styleId)) productBySku.set(product.styleId, product);
  }

  const groups = new Map<string, InvoiceLine & { challanNumbers: string[]; from: Date; to: Date }>();
  for (const challan of invoice.challans) {
    for (const line of challan.lines) {
      if (line.qty <= 0) continue;
      const product = productBySku.get(line.masterSku);
      const description = descriptionOf(product?.category ?? null, product?.name ?? null);
      const code = hsn.get(line.masterSku) || '6204';
      const rate = Number(line.rate);
      const key = `${description}|${code}|${rate}`;
      const group = groups.get(key) ?? {
        description,
        hsn: code,
        gstPercent,
        qty: 0,
        rate,
        amount: 0,
        challans: '',
        period: '',
        challanNumbers: [],
        from: challan.challanDate,
        to: challan.challanDate,
      };
      group.qty += line.qty;
      group.amount = round2(group.amount + Number(line.amount));
      if (!group.challanNumbers.includes(challan.number)) group.challanNumbers.push(challan.number);
      if (challan.challanDate < group.from) group.from = challan.challanDate;
      if (challan.challanDate > group.to) group.to = challan.challanDate;
      groups.set(key, group);
    }
  }
  const lines = [...groups.values()].map((group) => ({
    description: group.description,
    hsn: group.hsn,
    gstPercent: group.gstPercent,
    qty: group.qty,
    rate: group.rate,
    amount: group.amount,
    challans: challanRange(group.challanNumbers),
    period: periodText(group.from, group.to),
  }));

  return writeDfInvoicePdf({
    id: invoice.id,
    number: invoice.number,
    invoiceDate: invoice.invoiceDate,
    vendorName: vendorName(invoice.vendor),
    gstin: invoice.vendor.gstin,
    gstPercent,
    lines,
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
    await generateDueDfInvoices(own ?? undefined);
    const challans = await prisma.dfChallan.findMany({
      where: vendorFilter(own, req.query.vendorId),
      orderBy: [{ challanDate: 'desc' }, { seq: 'desc' }],
      include: {
        vendor: { select: { id: true, name: true, warehouseName: true, gstPercent: true } },
        invoice: { select: { id: true, number: true } },
        lines: { orderBy: { masterSku: 'asc' } },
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
    await generateDueDfInvoices(vendorId);
    res.status(201).json({ id: challan.id, number: challan.number, status: challan.status });
  }),
);

dfRouter.get(
  '/challans/:id/pdf',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const challan = await prisma.dfChallan.findFirst({
      where: { id: String(req.params.id), ...(own ? { vendorId: own } : {}) },
      select: { id: true, number: true },
    });
    if (!challan) throw notFound('Challan not found');
    const stored = await challanPdf(challan.id);
    await sendPdf(res, stored, `Challan-${challan.number}.pdf`);
  }),
);

dfRouter.get(
  '/invoices',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    await generateDueDfInvoices(own ?? undefined);
    const invoices = await prisma.dfInvoice.findMany({
      where: vendorFilter(own, req.query.vendorId),
      orderBy: [{ periodEnd: 'desc' }, { seq: 'desc' }],
      include: {
        vendor: { select: { id: true, name: true, warehouseName: true, gstPercent: true } },
        challans: { orderBy: [{ challanDate: 'asc' }, { seq: 'asc' }], include: { lines: true } },
      },
    });
    res.json({
      invoices: invoices.map((invoice) => {
        const taxable = round2(invoice.challans.reduce((sum, challan) => sum + challan.lines.reduce((n, line) => n + Number(line.amount), 0), 0));
        const tax = round2((taxable * gstOf(invoice.vendor.gstPercent)) / 100);
        return {
          id: invoice.id,
          number: invoice.number,
          periodStart: dateOnly(invoice.periodStart),
          periodEnd: dateOnly(invoice.periodEnd),
          invoiceDate: dateOnly(invoice.invoiceDate),
          vendor: { id: invoice.vendor.id, name: vendorName(invoice.vendor) },
          challans: invoice.challans.map((challan) => ({ id: challan.id, number: challan.number, challanDate: dateOnly(challan.challanDate) })),
          units: invoice.challans.reduce((sum, challan) => sum + challan.lines.reduce((n, line) => n + line.qty, 0), 0),
          taxable,
          tax,
          total: Math.round(taxable + tax),
        };
      }),
    });
  }),
);

dfRouter.get(
  '/invoices/:id/pdf',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const invoice = await prisma.dfInvoice.findFirst({
      where: { id: String(req.params.id), ...(own ? { vendorId: own } : {}) },
      select: { id: true, number: true },
    });
    if (!invoice) throw notFound('Invoice not found');
    const stored = await invoicePdf(invoice.id);
    await sendPdf(res, stored, `DF-Invoice-${invoice.number}.pdf`);
  }),
);

const returnSchema = z.object({
  vendorId: z.string().uuid(),
  returnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  orderId: z.string().trim().max(80).optional(),
  masterSku: z.string().trim().min(1),
  qty: z.number().int().positive(),
  condition: z.enum(['USABLE', 'DAMAGED']),
  note: z.string().trim().max(300).optional(),
});

dfRouter.get(
  '/returns',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const returns = await prisma.dfReturn.findMany({
      where: vendorFilter(own, req.query.vendorId),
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
          condition: row.condition,
          status: row.status,
          note: row.note,
          settledAt: row.settledAt,
          vendorPaid: row.condition === 'USABLE',
          deduction: row.condition === 'DAMAGED' ? amount : 0,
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
        condition: body.condition,
        status: body.condition === 'USABLE' ? 'HELD_AT_COCOBLUE' : 'AT_AFK_WAREHOUSE',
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
    if (row.condition !== 'DAMAGED') throw badRequest('A usable return stays at the Cocoblue warehouse');
    if (row.status === 'RETURNED_TO_VENDOR') throw badRequest('This return has already gone to the vendor');
    await prisma.dfReturn.update({ where: { id: row.id }, data: { status: 'RETURNED_TO_VENDOR' } });
    res.json({ ok: true });
  }),
);

async function paymentSummary(vendorId?: string) {
  await generateDueDfInvoices(vendorId);
  const where = vendorId ? { vendorId } : {};
  const [vendors, invoices, returns, payments] = await Promise.all([
    prisma.vendor.findMany({
      where: vendorId ? { id: vendorId } : { OR: [{ dfInvoices: { some: {} } }, { dfChallans: { some: {} } }, { dfReturns: { some: {} } }, { dfPayments: { some: {} } }] },
      select: { id: true, name: true, warehouseName: true, gstPercent: true },
    }),
    prisma.dfInvoice.findMany({ where, include: { challans: { include: { lines: true } }, vendor: { select: { gstPercent: true } } } }),
    prisma.dfReturn.findMany({ where, include: { vendor: { select: { gstPercent: true } } } }),
    prisma.dfPayment.findMany({ where, orderBy: { paidAt: 'desc' }, include: { vendor: { select: { id: true, name: true, warehouseName: true } } } }),
  ]);

  const rows = vendors.map((vendor) => {
    const invoiced = round2(invoices.filter((invoice) => invoice.vendorId === vendor.id).reduce((sum, invoice) => {
      const taxable = invoice.challans.reduce((n, challan) => n + challan.lines.reduce((m, line) => m + Number(line.amount), 0), 0);
      return sum + Math.round(taxable + (taxable * gstOf(invoice.vendor.gstPercent)) / 100);
    }, 0));
    const vendorReturns = returns.filter((row) => row.vendorId === vendor.id);
    const damaged = round2(vendorReturns.filter((row) => row.condition === 'DAMAGED').reduce((sum, row) => {
      const taxable = row.qty * Number(row.rate);
      return sum + taxable * (1 + gstOf(row.vendor.gstPercent) / 100);
    }, 0));
    const usable = vendorReturns.filter((row) => row.condition === 'USABLE').reduce((sum, row) => sum + row.qty, 0);
    const paid = round2(payments.filter((payment) => payment.vendorId === vendor.id).reduce((sum, payment) => sum + Number(payment.amount), 0));
    return {
      vendor: { id: vendor.id, name: vendorName(vendor) },
      invoiced,
      damagedDeduction: damaged,
      usableReturnUnits: usable,
      paid,
      pending: round2(invoiced - damaged - paid),
    };
  });
  return {
    rows,
    payments: payments.map((payment) => ({
      id: payment.id,
      vendor: { id: payment.vendor.id, name: vendorName(payment.vendor) },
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
  vendorId: z.string().uuid(),
  amount: z.number().positive(),
  utr: z.string().trim().min(1).max(80),
  note: z.string().trim().max(300).optional(),
});

dfRouter.post(
  '/payments',
  requireRole('ADMIN', 'ACCOUNTS'),
  validate(paymentSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof paymentSchema>;
    const summary = await paymentSummary(body.vendorId);
    const unsettled = await prisma.dfReturn.findMany({
      where: { vendorId: body.vendorId, condition: 'DAMAGED', settledAt: null },
      include: { vendor: { select: { gstPercent: true } } },
    });
    const deduction = round2(unsettled.reduce((sum, row) => {
      const taxable = row.qty * Number(row.rate);
      return sum + taxable * (1 + gstOf(row.vendor.gstPercent) / 100);
    }, 0));
    const payment = await prisma.$transaction(async (tx) => {
      const created = await tx.dfPayment.create({
        data: {
          vendorId: body.vendorId,
          amount: body.amount,
          deduction,
          utr: body.utr,
          note: body.note || null,
          createdById: req.user!.id,
        },
      });
      if (unsettled.length) {
        await tx.dfReturn.updateMany({ where: { id: { in: unsettled.map((row) => row.id) } }, data: { settledAt: new Date() } });
      }
      return created;
    });
    res.status(201).json({ id: payment.id, pendingBefore: summary.rows[0]?.pending ?? null });
  }),
);

dfRouter.get(
  '/overview',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    await generateDueDfInvoices(own ?? undefined);
    const where = own ? { vendorId: own } : {};
    const [challans, invoices, returns, summary, uninvoiced] = await Promise.all([
      prisma.dfChallan.count({ where }),
      prisma.dfInvoice.count({ where }),
      prisma.dfReturn.count({ where }),
      paymentSummary(own ?? undefined),
      prisma.dfChallan.count({ where: { ...where, invoiceId: null } }),
    ]);
    res.json({
      challans,
      invoices,
      returns,
      uninvoiced,
      invoiced: round2(summary.rows.reduce((sum, row) => sum + row.invoiced, 0)),
      paid: round2(summary.rows.reduce((sum, row) => sum + row.paid, 0)),
      damagedDeduction: round2(summary.rows.reduce((sum, row) => sum + row.damagedDeduction, 0)),
      pending: round2(summary.rows.reduce((sum, row) => sum + row.pending, 0)),
    });
  }),
);
