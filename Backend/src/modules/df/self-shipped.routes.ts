import { randomInt, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Router, raw } from 'express';
import type { Request } from 'express';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { asyncHandler, requireRole, validate } from '../../shared/middleware.js';
import { canReadChallanImage, dfDocumentPath, round2 } from '../../shared/df-documents.js';
import { challanReadyToInvoice, invoiceableQty, parseAmazonOrders, parseSelfShippedSheet, verifySelfShippedOrders } from './self-shipped-verify.js';

export const selfShippedRouter = Router();

export const UPLOAD_DIR = path.resolve(path.dirname(dfDocumentPath('x')), 'self-shipped');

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

const vendorName = (vendor: { name: string; warehouseName: string | null }) => vendor.warehouseName || vendor.name;
const nameKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
const skuKey = (value: string) => value.toUpperCase().replace(/[\s_]+/g, '-');
const dateOnly = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const utcDate = (value: string) => new Date(`${value}T00:00:00.000Z`);

export function initials(name: string) {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return 'DF';
  if (words.length === 1) return words[0]!.slice(0, 2);
  return words.slice(0, 2).map((word) => word[0]).join('');
}

function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if ('result' in value) return cellText(value.result as ExcelJS.CellValue);
    if ('text' in value) return String(value.text).trim();
    if ('richText' in value) return value.richText.map((part) => part.text).join('').trim();
    return '';
  }
  return String(value).trim();
}

function headerKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

interface ParsedRow {
  rowNumber: number;
  orderDate: Date | null;
  orderId: string;
  asin: string;
  whName: string;
  sku: string;
  masterSku: string;
  category: string;
  qty: number;
  trackingId: string;
}

function parseOrderDate(text: string): Date | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (!iso) return null;
  const date = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Reads the DF Sale Data sheet, or any sheet with Order ID, ASIN and Item Quantity columns. */
export async function parseManifest(buffer: Buffer, fileName: string) {
  if (!/\.xlsx$/i.test(fileName)) throw badRequest('Upload an Excel file in .xlsx format');
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    throw badRequest('Could not read this file. Upload a valid .xlsx file.');
  }

  const candidates = [...workbook.worksheets].sort((a, b) => {
    const score = (sheet: ExcelJS.Worksheet) => (headerKey(sheet.name) === 'dfsaledata' ? 0 : 1);
    return score(a) - score(b);
  });

  for (const sheet of candidates) {
    let headerRow = 0;
    let columns = new Map<string, number>();
    const limit = Math.min(sheet.rowCount, 10);
    for (let rowNumber = 1; rowNumber <= limit; rowNumber += 1) {
      const found = new Map<string, number>();
      sheet.getRow(rowNumber).eachCell((cell, col) => {
        const key = headerKey(cellText(cell.value));
        if (key && !found.has(key)) found.set(key, col);
      });
      if (found.has('orderid') && found.has('itemquantity') && (found.has('asin') || found.has('vendorcode'))) {
        headerRow = rowNumber;
        columns = found;
        break;
      }
    }
    if (!headerRow) continue;

    const rows: ParsedRow[] = [];
    let skipped = 0;
    const get = (row: ExcelJS.Row, ...names: string[]) => {
      for (const name of names) {
        const col = columns.get(name);
        if (col) {
          const text = cellText(row.getCell(col).value);
          if (text) return text;
        }
      }
      return '';
    };

    for (let rowNumber = headerRow + 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber);
      const orderId = get(row, 'orderid');
      const asin = get(row, 'asin');
      const sku = get(row, 'vendorcode', 'sku', 'vendorsku');
      const qtyText = get(row, 'itemquantity', 'qty', 'quantity');
      if (!orderId && !asin && !sku) continue;
      const qty = Number(qtyText.replace(/,/g, ''));
      if (!orderId || (!asin && !sku) || !Number.isInteger(qty) || qty < 1) {
        skipped += 1;
        continue;
      }
      rows.push({
        rowNumber,
        orderDate: parseOrderDate(get(row, 'orderplacedate', 'orderdate')),
        orderId,
        asin,
        whName: get(row, 'whname', 'vendorname'),
        sku,
        masterSku: get(row, 'mastersku'),
        category: get(row, 'category'),
        qty,
        trackingId: get(row, 'trackingid'),
      });
    }
    return { sheetName: sheet.name, rows, skipped };
  }

  throw badRequest('This file does not have the DF Sale Data columns. It needs Order ID, ASIN or Vendor Code, and Item Quantity.');
}

selfShippedRouter.post(
  '/manifests/upload',
  requireRole('VENDOR'),
  raw({ type: '*/*', limit: '20mb' }),
  asyncHandler(async (req, res) => {
    const vendorId = await ownVendorId(req);
    if (!vendorId) throw forbidden('Only the vendor can upload a manifest');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('No file received');
    const fileName = String(req.query.filename ?? 'manifest.xlsx').slice(0, 200);

    const vendor = await prisma.vendor.findUniqueOrThrow({ where: { id: vendorId } });
    const parsed = await parseSelfShippedSheet(req.body, fileName);
    const links = await prisma.productVendor.findMany({
      where: { vendorId },
      include: { product: { select: { id: true, sku: true, asin: true, masterSku: true, styleId: true } } },
    });

    const byAsin = new Map<string, typeof links[number]>();
    const bySku = new Map<string, typeof links[number]>();
    for (const link of links) {
      if (link.product.asin && !byAsin.has(link.product.asin.toUpperCase())) byAsin.set(link.product.asin.toUpperCase(), link);
      bySku.set(skuKey(link.product.sku), link);
    }

    const ownNames = new Set([nameKey(vendor.name), nameKey(vendor.warehouseName ?? '')].filter(Boolean));
    // The sheet spells Kaaheera as Kaheera in some rows.
    const sameVendor = (name: string) => {
      const key = nameKey(name);
      if (!key || ownNames.has(key)) return true;
      return [...ownNames].some((own) => own.replace(/(.)\1+/g, '$1') === key.replace(/(.)\1+/g, '$1'));
    };

    const existing = await prisma.dfManifestLine.findMany({ where: { vendorId }, select: { sourceKey: true } });
    const known = new Set(existing.map((line) => line.sourceKey));
    const occurrences = new Map<string, number>();

    let otherVendor = 0;
    let duplicates = 0;
    const lines: {
      rowNumber: number;
      orderDate: Date | null;
      orderId: string;
      asin: string | null;
      sku: string;
      masterSku: string | null;
      category: string | null;
      qty: number;
      trackingId: string | null;
      productId: string | null;
      rate: number | null;
      sourceKey: string;
    }[] = [];

    for (const row of parsed.rows) {
      if (!sameVendor(row.whName)) {
        otherVendor += 1;
        continue;
      }
      const base = [row.orderId, row.asin, row.sku, row.trackingId, row.qty].join('|');
      const occurrence = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, occurrence);
      const sourceKey = `${base}|${occurrence}`;
      if (known.has(sourceKey)) {
        duplicates += 1;
        continue;
      }
      known.add(sourceKey);

      const link = (row.sku ? bySku.get(skuKey(row.sku)) : undefined) ?? (row.asin ? byAsin.get(row.asin.toUpperCase()) : undefined);
      lines.push({
        rowNumber: row.rowNumber,
        orderDate: row.orderDate,
        orderId: row.orderId,
        asin: row.asin || link?.product.asin || null,
        sku: link?.product.sku || row.sku || row.masterSku || row.asin,
        masterSku: row.masterSku || link?.product.masterSku || null,
        category: row.category || null,
        qty: row.qty,
        trackingId: row.trackingId || null,
        productId: link?.product.id ?? null,
        rate: link?.whRate == null ? null : Number(link.whRate),
        sourceKey,
      });
    }

    if (!lines.length) {
      const reasons = [
        duplicates ? `${duplicates} ${duplicates === 1 ? 'row is' : 'rows are'} already on your manifest` : '',
        otherVendor ? `${otherVendor} ${otherVendor === 1 ? 'row belongs' : 'rows belong'} to another vendor` : '',
        parsed.skipped ? `${parsed.skipped} ${parsed.skipped === 1 ? 'row is' : 'rows are'} missing an order ID, item, or quantity` : '',
      ].filter(Boolean);
      throw badRequest(reasons.length ? `No new rows were added. ${reasons.join('. ')}.` : 'No order rows were found in this file.');
    }

    const eligible = lines.filter((line) => line.productId && line.rate !== null);
    const grouped = new Map<string, { productId: string; masterSku: string; asin: string | null; qty: number; rate: number }>();
    for (const line of eligible) {
      const current = grouped.get(line.sku);
      if (current) current.qty += line.qty;
      else grouped.set(line.sku, {
        productId: line.productId!,
        masterSku: line.sku,
        asin: line.asin,
        qty: line.qty,
        rate: Number(line.rate),
      });
    }
    const product = eligible.length
      ? await prisma.product.findFirst({
          where: { id: { in: eligible.map((line) => line.productId!) }, brand: { not: null } },
          select: { brand: true },
        })
      : null;

    const result = await prisma.$transaction(async (tx) => {
      const upload = await tx.dfManifestUpload.create({
        data: {
          vendorId,
          fileName,
          sheetName: parsed.sheetName,
          imported: lines.length,
          skipped: parsed.skipped + otherVendor,
          duplicates,
          createdById: req.user!.id,
          lines: { create: lines.map((line) => ({ ...line, vendorId })) },
        },
      });
      if (!eligible.length) return { upload, challan: null };

      const count = await tx.dfChallan.count({ where: { vendorId } });
      let number = `${initials(vendorName(vendor))}${count + 1}`;
      for (let suffix = count + 1; await tx.dfChallan.findUnique({ where: { vendorId_number: { vendorId, number } }, select: { id: true } }); suffix += 1) {
        number = `${initials(vendorName(vendor))}${suffix + 1}`;
      }
      const challan = await tx.dfChallan.create({
        data: {
          number,
          vendorId,
          challanDate: utcDate(todayIst()),
          brand: product?.brand || 'Tavasya',
          status: 'CONFIRMED',
          model: 'SELF_SHIPPED',
          createdById: req.user!.id,
          lines: {
            create: [...grouped.values()].map((line) => ({
              ...line,
              amount: round2(line.qty * line.rate),
            })),
          },
        },
      });
      const eligibleKeys = new Set(eligible.map((line) => line.sourceKey));
      await tx.dfManifestLine.updateMany({
        where: { uploadId: upload.id, sourceKey: { in: [...eligibleKeys] } },
        data: { challanId: challan.id },
      });
      return { upload, challan };
    });
    const { upload, challan } = result;
    if (challan) await verifySelfShippedOrders();

    res.status(201).json({
      id: upload.id,
      challan: challan ? { id: challan.id, number: challan.number } : null,
      notOnChallan: lines.length - eligible.length,
      fileName,
      sheetName: parsed.sheetName,
      imported: lines.length,
      duplicates,
      skipped: parsed.skipped,
      otherVendor,
      unmatched: lines.filter((line) => !line.productId).length,
      withoutPrice: lines.filter((line) => line.productId && line.rate === null).length,
    });
  }),
);

const challanSelect = {
  id: true,
  number: true,
  challanDate: true,
  invoiceTraceNumber: true,
  uploadedInvoiceFileName: true,
  sealFileName: true,
  signatureFileName: true,
  lines: { select: { qty: true, amount: true } },
  manifestLines: { select: { qty: true, verifiedQty: true, invoicedQty: true } },
} as const;

function challanSummary(challan: {
  id: string;
  number: string;
  challanDate: Date;
  invoiceTraceNumber: string | null;
  uploadedInvoiceFileName: string | null;
  sealFileName: string | null;
  signatureFileName: string | null;
  lines: { qty: number; amount: { toString(): string } }[];
  manifestLines: { qty: number; verifiedQty: number; invoicedQty: number }[];
}) {
  const pieces = challan.manifestLines.length
    ? challan.manifestLines.reduce((sum, line) => sum + line.qty, 0)
    : challan.lines.reduce((sum, line) => sum + line.qty, 0);
  const verifiedPieces = challan.manifestLines.reduce((sum, line) => sum + line.verifiedQty, 0);
  const invoiceablePieces = challanReadyToInvoice(challan.manifestLines)
    ? challan.manifestLines.reduce((sum, line) => sum + invoiceableQty(line), 0)
    : 0;
  return {
    id: challan.id,
    number: challan.number,
    challanDate: dateOnly(challan.challanDate),
    invoiceTraceNumber: challan.invoiceTraceNumber,
    uploadedInvoiceFileName: challan.uploadedInvoiceFileName,
    sealFileName: challan.sealFileName,
    signatureFileName: challan.signatureFileName,
    units: challan.lines.reduce((sum, line) => sum + line.qty, 0),
    taxable: round2(challan.lines.reduce((sum, line) => sum + Number(line.amount), 0)),
    verifiedPieces: challan.manifestLines.length ? verifiedPieces : null,
    overpiecedPieces: challan.manifestLines.length ? Math.max(0, pieces - verifiedPieces) : null,
    invoiceablePieces: challan.manifestLines.length ? invoiceablePieces : null,
  };
}

/** Each bulk upload is one manifest, with its challan available on the same row. Earlier challans that were not made from an upload are listed too. */
selfShippedRouter.get(
  '/manifests',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const where = vendorFilter(own, req.query.vendorId);
    const q = String(req.query.q ?? '').trim();

    const [uploads, earlier] = await Promise.all([
      prisma.dfManifestUpload.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: {
          vendor: { select: { id: true, name: true, warehouseName: true } },
          lines: {
            select: {
              qty: true,
              orderId: true,
              sku: true,
              masterSku: true,
              asin: true,
              trackingId: true,
              invoiceId: true,
              challanId: true,
              productId: true,
              rate: true,
              verifiedQty: true,
              invoicedQty: true,
              verifyRemark: true,
              challan: { select: challanSelect },
            },
          },
        },
      }),
      prisma.dfChallan.findMany({
        where: { ...where, model: 'SELF_SHIPPED', manifestLines: { none: {} } },
        orderBy: [{ challanDate: 'desc' }, { seq: 'desc' }],
        select: {
          ...challanSelect,
          vendor: { select: { id: true, name: true, warehouseName: true } },
          lines: { select: { qty: true, amount: true, masterSku: true, asin: true } },
        },
      }),
    ]);

    const needle = q.toLowerCase();
    const matches = (values: (string | null | undefined)[]) => !needle || values.some((value) => value?.toLowerCase().includes(needle));

    const manifests = uploads
      .filter((upload) => matches([
        upload.fileName,
        ...upload.lines.flatMap((line) => [line.orderId, line.sku, line.masterSku, line.asin, line.trackingId, line.invoiceId, line.challan?.number]),
      ]))
      .map((upload) => {
        const challans = new Map<string, ReturnType<typeof challanSummary>>();
        for (const line of upload.lines) {
          if (line.challan && !challans.has(line.challan.id)) challans.set(line.challan.id, challanSummary(line.challan));
        }
        return {
          id: upload.id,
          kind: 'upload' as const,
          fileName: upload.fileName,
          sheetName: upload.sheetName,
          createdAt: upload.createdAt,
          vendor: { id: upload.vendor.id, name: vendorName(upload.vendor) },
          orders: upload.lines.length,
          pieces: upload.lines.reduce((sum, line) => sum + line.qty, 0),
          notOnChallan: upload.lines.filter((line) => !line.challanId).length,
          challans: [...challans.values()],
        };
      });

    const earlierChallans = earlier
      .filter((challan) => matches([challan.number, ...challan.lines.flatMap((line) => [line.masterSku, line.asin])]))
      .map((challan) => ({
        id: challan.id,
        kind: 'challan' as const,
        fileName: `Challan ${challan.number}`,
        sheetName: null,
        createdAt: challan.challanDate,
        vendor: { id: challan.vendor.id, name: vendorName(challan.vendor) },
        orders: null,
        pieces: challan.lines.reduce((sum, line) => sum + line.qty, 0),
        notOnChallan: 0,
        challans: [challanSummary(challan)],
        items: challan.lines.map((line) => ({
          sku: line.masterSku,
          asin: line.asin,
          qty: line.qty,
          amount: Number(line.amount),
        })),
      }));

    res.json({
      manifests: [...manifests, ...earlierChallans].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    });
  }),
);

selfShippedRouter.get(
  '/manifests/:id/lines',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const upload = await prisma.dfManifestUpload.findFirst({
      where: { id: String(req.params.id), ...(own ? { vendorId: own } : {}) },
      include: {
        lines: {
          orderBy: [{ orderDate: 'desc' }, { rowNumber: 'asc' }],
          include: { challan: { select: { id: true, number: true } } },
        },
      },
    });
    if (!upload) throw notFound('Uploaded file not found');
    res.json({
      lines: upload.lines.map((line) => ({
        id: line.id,
        orderDate: dateOnly(line.orderDate),
        orderId: line.orderId,
        asin: line.asin,
        sku: line.sku,
        masterSku: line.masterSku,
        qty: line.qty,
        trackingId: line.trackingId,
        rate: line.rate === null ? null : Number(line.rate),
        matched: Boolean(line.productId),
        verifiedQty: line.verifiedQty,
        invoicedQty: line.invoicedQty,
        verifyRemark: line.verifyRemark,
        invoiceId: line.invoiceId,
        challan: line.challan,
      })),
    });
  }),
);

const challanFromManifest = z.object({
  challanDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the challan date'),
  number: z.string().trim().max(40).optional(),
  brand: z.string().trim().max(80).optional(),
  lineIds: z.array(z.string().uuid()).min(1, 'Select at least one order'),
});

selfShippedRouter.post(
  '/challans',
  requireRole('VENDOR'),
  validate(challanFromManifest),
  asyncHandler(async (req, res) => {
    const vendorId = await ownVendorId(req);
    if (!vendorId) throw forbidden('Only the vendor can create a challan');
    const body = req.body as z.infer<typeof challanFromManifest>;
    if (body.challanDate > todayIst()) throw badRequest('The challan date cannot be in the future');

    const ids = [...new Set(body.lineIds)];
    const selected = await prisma.dfManifestLine.findMany({ where: { id: { in: ids }, vendorId } });
    if (selected.length !== ids.length) throw badRequest('Some selected rows are not in your orders. Refresh and try again.');
    const used = selected.find((line) => line.challanId);
    if (used) throw badRequest(`Order ${used.orderId} is already on a challan.`);
    const unmatched = selected.find((line) => !line.productId);
    if (unmatched) throw badRequest(`${unmatched.sku} on order ${unmatched.orderId} is not one of your items. Ask AFK to link it to your vendor.`);
    const unpriced = selected.find((line) => line.rate === null);
    if (unpriced) throw badRequest(`${unpriced.sku} has no Wh TP. Ask AFK to add its price.`);

    const vendor = await prisma.vendor.findUniqueOrThrow({ where: { id: vendorId } });
    const grouped = new Map<string, { productId: string; masterSku: string; asin: string | null; qty: number; rate: number }>();
    for (const line of selected) {
      const current = grouped.get(line.sku);
      if (current) current.qty += line.qty;
      else grouped.set(line.sku, {
        productId: line.productId!,
        masterSku: line.sku,
        asin: line.asin,
        qty: line.qty,
        rate: Number(line.rate),
      });
    }

    const product = await prisma.product.findFirst({
      where: { id: { in: selected.map((line) => line.productId!) }, brand: { not: null } },
      select: { brand: true },
    });
    const count = await prisma.dfChallan.count({ where: { vendorId } });
    const number = body.number || `${initials(vendorName(vendor))}${count + 1}`;
    if (await prisma.dfChallan.findUnique({ where: { vendorId_number: { vendorId, number } } })) {
      throw badRequest(`Challan ${number} already exists`);
    }

    const challan = await prisma.$transaction(async (tx) => {
      const created = await tx.dfChallan.create({
        data: {
          number,
          vendorId,
          challanDate: utcDate(body.challanDate),
          brand: body.brand || product?.brand || null,
          status: 'CONFIRMED',
          model: 'SELF_SHIPPED',
          createdById: req.user!.id,
          lines: {
            create: [...grouped.values()].map((line) => ({
              ...line,
              amount: round2(line.qty * line.rate),
            })),
          },
        },
      });
      const linked = await tx.dfManifestLine.updateMany({
        where: { id: { in: ids }, vendorId, challanId: null },
        data: { challanId: created.id },
      });
      if (linked.count !== ids.length) throw badRequest('Some selected rows were added to a challan just now. Refresh and try again.');
      return created;
    });
    await verifySelfShippedOrders();

    res.status(201).json({ id: challan.id, number: challan.number, status: challan.status });
  }),
);

const AMAZON_READERS = ['ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS'] as const;

/** Amazon order files Admin has uploaded, newest first. */
selfShippedRouter.get(
  '/amazon-orders',
  requireRole(...AMAZON_READERS),
  asyncHandler(async (_req, res) => {
    const uploads = await prisma.dfAmazonUpload.findMany({
      orderBy: { createdAt: 'desc' },
      include: { lines: { select: { qty: true } } },
    });
    res.json({
      uploads: uploads.map((upload) => ({
        id: upload.id,
        fileName: upload.fileName,
        sheetName: upload.sheetName,
        imported: upload.imported,
        duplicates: upload.duplicates,
        pieces: upload.lines.reduce((sum, line) => sum + line.qty, 0),
        hasFile: Boolean(upload.storedName),
        createdAt: upload.createdAt,
      })),
    });
  }),
);

selfShippedRouter.get(
  '/amazon-orders/:id/lines',
  requireRole(...AMAZON_READERS),
  asyncHandler(async (req, res) => {
    const upload = await prisma.dfAmazonUpload.findUnique({
      where: { id: String(req.params.id) },
      include: { lines: { orderBy: { rowNumber: 'asc' } } },
    });
    if (!upload) throw notFound('Amazon orders file not found');
    res.json({
      lines: upload.lines.map((line) => ({
        id: line.id,
        rowNumber: line.rowNumber,
        orderId: line.orderId,
        trackingId: line.trackingId,
        sku: line.sku,
        asin: line.asin,
        qty: line.qty,
        invoiceId: line.invoiceId,
      })),
    });
  }),
);

selfShippedRouter.get(
  '/amazon-orders/:id/file',
  requireRole(...AMAZON_READERS),
  asyncHandler(async (req, res) => {
    const upload = await prisma.dfAmazonUpload.findUnique({ where: { id: String(req.params.id) } });
    if (!upload) throw notFound('Amazon orders file not found');
    if (!upload.storedName) throw notFound('The original Amazon orders file was not saved');
    const file = path.join(UPLOAD_DIR, path.basename(upload.storedName));
    try {
      await access(file);
    } catch {
      throw notFound('The uploaded Amazon orders file could not be found');
    }
    res.setHeader('Content-Type', upload.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${upload.fileName.replace(/"/g, '')}"`);
    createReadStream(file).pipe(res);
  }),
);

/** Admin uploads the Amazon orders file. The system then verifies Self-Shipped challan orders against it. */
selfShippedRouter.post(
  '/amazon-orders',
  requireRole('ADMIN'),
  raw({ type: '*/*', limit: '20mb' }),
  asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('No file received');
    const fileName = String(req.query.filename ?? 'amazon-orders.xlsx').slice(0, 200);
    const parsed = await parseAmazonOrders(req.body, fileName);
    const occurrences = new Map<string, number>();
    const rows = parsed.rows.map((row) => {
      const base = [row.orderId, row.trackingId, row.asin, row.sku, row.qty].join('|');
      const occurrence = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, occurrence);
      return {
        rowNumber: row.rowNumber,
        orderId: row.orderId,
        trackingId: row.trackingId || null,
        sku: row.sku || null,
        asin: row.asin || null,
        qty: row.qty,
        invoiceId: row.invoiceId || null,
        sourceKey: `${base}|${occurrence}`,
      };
    });
    const known = new Map((await prisma.dfAmazonLine.findMany({
      where: { sourceKey: { in: rows.map((row) => row.sourceKey) } },
      select: { id: true, sourceKey: true, invoiceId: true },
    })).map((line) => [line.sourceKey, line]));
    const lines = rows.filter((row) => !known.has(row.sourceKey));
    const invoiceUpdates = rows.filter((row) => {
      const existing = known.get(row.sourceKey);
      return Boolean(existing && row.invoiceId && existing.invoiceId !== row.invoiceId);
    });
    const duplicates = rows.length - lines.length;
    if (!lines.length && !invoiceUpdates.length) {
      throw badRequest(duplicates ? 'No new Amazon orders were added. Every row in this file was already uploaded.' : 'No Amazon order rows were found in this file.');
    }
    if (lines.length) {
      const ext = /\.csv$/i.test(fileName) ? 'csv' : 'xlsx';
      const storedName = `amazon-${randomUUID()}.${ext}`;
      await mkdir(UPLOAD_DIR, { recursive: true });
      await writeFile(path.join(UPLOAD_DIR, storedName), req.body);
      await prisma.dfAmazonUpload.create({
        data: {
          fileName,
          sheetName: parsed.sheetName,
          imported: lines.length,
          duplicates,
          storedName,
          mimeType: ext === 'csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          createdById: req.user!.id,
          lines: { create: lines },
        },
      });
    }
    for (const row of invoiceUpdates) {
      const existing = known.get(row.sourceKey);
      if (!existing) continue;
      await prisma.dfAmazonLine.update({
        where: { id: existing.id },
        data: { invoiceId: row.invoiceId },
      });
    }
    const verified = await verifySelfShippedOrders();
    const challanLines = await prisma.dfManifestLine.findMany({
      where: { challanId: { not: null } },
      select: { qty: true, verifiedQty: true },
    });
    const waitingPieces = challanLines.reduce((sum, line) => sum + Math.max(0, line.qty - line.verifiedQty), 0);
    res.status(201).json({
      fileName,
      orders: lines.length,
      duplicates,
      skipped: parsed.skipped,
      invoiceIdsUpdated: invoiceUpdates.length,
      verifiedPieces: verified.verifiedPieces,
      overpiecedPieces: verified.overpiecedPieces,
      waitingPieces,
    });
  }),
);

export function fileKind(buffer: Buffer) {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return { ext: 'pdf', mime: 'application/pdf' };
  if (buffer[0] === 0x89 && buffer.subarray(1, 4).toString('latin1') === 'PNG') return { ext: 'png', mime: 'image/png' };
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

/** The unique invoice ID: SS- for Self-Shipped, CN- for Centralised, DF- for one covering both. */
async function uniqueTraceNumber(prefix: 'SS' | 'CN' | 'DF') {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const trace = `${prefix}-${randomInt(10_000_000, 100_000_000)}`;
    const exists = await prisma.dfUploadedInvoice.findFirst({ where: { traceNumber: trace }, select: { id: true } })
      ?? await prisma.dfChallan.findFirst({ where: { invoiceTraceNumber: trace }, select: { id: true } });
    if (!exists) return trace;
  }
  return `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

async function vendorChallan(req: Request) {
  const vendorId = await ownVendorId(req);
  if (!vendorId) throw forbidden('Only the vendor can upload files for its challan');
  const challan = await prisma.dfChallan.findFirst({ where: { id: String(req.params.id), vendorId } });
  if (!challan) throw notFound('Challan not found');
  return challan;
}

/** Saves the vendor's invoice file and returns the columns that point to it. */
async function saveInvoice(body: unknown, requestedName: unknown) {
  if (!Buffer.isBuffer(body) || !body.length) throw badRequest('No file received');
  const kind = fileKind(body);
  if (!kind || (kind.ext !== 'pdf' && kind.ext !== 'png' && kind.ext !== 'jpg')) {
    throw badRequest('Upload the invoice as a PDF, PNG, or JPG file.');
  }
  const fileName = path.basename(String(requestedName ?? `invoice.${kind.ext}`)).slice(0, 200);
  const storedName = `invoice-${randomUUID()}.${kind.ext}`;
  await mkdir(UPLOAD_DIR, { recursive: true });
  await writeFile(path.join(UPLOAD_DIR, storedName), body);
  return { uploadedInvoiceFileName: fileName, uploadedInvoiceStoredName: storedName, uploadedInvoiceMimeType: kind.mime, uploadedInvoiceAt: new Date() };
}

const gstOf = (value: unknown) => (value === null || value === undefined ? 5 : Number(value));

/** Pieces and taxable amount that can go on the next invoice for these challans. */
function invoiceSlice(challan: {
  model: string;
  vendor: { gstPercent: unknown };
  lines: { qty: number; receivedQty: number | null; rate: unknown; amount: unknown; masterSku: string }[];
  manifestLines: { id: string; sku: string; qty: number; verifiedQty: number; invoicedQty: number; rate: unknown }[];
}) {
  if (challan.model === 'SELF_SHIPPED' && challan.manifestLines.length) {
    if (!challanReadyToInvoice(challan.manifestLines)) {
      return { units: 0, taxable: 0, total: 0, lineIds: [] as string[] };
    }
    const lines = challan.manifestLines.flatMap((line) => {
      const qty = invoiceableQty(line);
      if (qty < 1 || line.rate === null) return [];
      return [{ id: line.id, qty, amount: round2(qty * Number(line.rate)) }];
    });
    const taxable = round2(lines.reduce((sum, line) => sum + line.amount, 0));
    const units = lines.reduce((sum, line) => sum + line.qty, 0);
    return { units, taxable, total: round2(taxable + (taxable * gstOf(challan.vendor.gstPercent)) / 100), lineIds: lines.map((line) => line.id) };
  }
  const billed = challan.lines.map((line) => {
    const qty = line.receivedQty === null ? line.qty : line.receivedQty;
    return { qty, amount: line.receivedQty === null ? Number(line.amount) : round2(qty * Number(line.rate)) };
  });
  const taxable = round2(billed.reduce((sum, line) => sum + line.amount, 0));
  return {
    units: billed.reduce((sum, line) => sum + line.qty, 0),
    taxable,
    total: round2(taxable + (taxable * gstOf(challan.vendor.gstPercent)) / 100),
    lineIds: [] as string[],
  };
}

/** One invoice for all the selected challans. They share its invoice ID. A Self-Shipped challan waits until every item is verified. */
selfShippedRouter.post(
  '/invoices',
  requireRole('VENDOR'),
  raw({ type: '*/*', limit: '15mb' }),
  asyncHandler(async (req, res) => {
    const vendorId = await ownVendorId(req);
    if (!vendorId) throw forbidden('Only the vendor can upload an invoice');
    const ids = [...new Set(String(req.query.challanIds ?? '').split(',').filter(Boolean))];
    if (!ids.length) throw badRequest('Select at least one challan.');
    const challans = await prisma.dfChallan.findMany({
      where: { id: { in: ids }, vendorId },
      include: {
        vendor: { select: { gstPercent: true } },
        lines: true,
        manifestLines: { select: { id: true, sku: true, qty: true, verifiedQty: true, invoicedQty: true, rate: true } },
      },
    });
    if (challans.length !== ids.length) throw badRequest('Some selected challans were not found. Refresh and try again.');
    const slices = challans.map((challan) => ({ challan, slice: invoiceSlice(challan) }));
    for (const { challan, slice } of slices) {
      // A Centralised challan exists only after the warehouse accepts the quantity.
      if (challan.model === 'CENTRALISED' && (!challan.receivedAt || challan.status === 'NOT_RECEIVED')) throw badRequest('The AFK warehouse has not accepted one of these yet, so it has no challan to invoice.');
      if (!challan.sealStoredName && !challan.signatureStoredName) throw badRequest(`Upload the seal or signature on challan ${challan.number} first.`);
      if (challan.model === 'SELF_SHIPPED' && challan.manifestLines.length) {
        if (!challanReadyToInvoice(challan.manifestLines) || slice.units < 1) {
          throw badRequest(`Challan ${challan.number} can be invoiced only after every item is verified.`);
        }
      } else if (challan.uploadedInvoiceStoredName || challan.invoiceId) {
        throw badRequest(`Challan ${challan.number} already has an invoice.`);
      }
    }
    const file = await saveInvoice(req.body, req.query.filename);
    const trace = await uniqueTraceNumber(challans.every((challan) => challan.model === 'CENTRALISED') ? 'CN' : challans.every((challan) => challan.model === 'SELF_SHIPPED') ? 'SS' : 'DF');
    const units = slices.reduce((sum, item) => sum + item.slice.units, 0);
    const total = round2(slices.reduce((sum, item) => sum + item.slice.total, 0));
    const lineIds = slices.flatMap((item) => item.slice.lineIds);
    await prisma.$transaction(async (tx) => {
      const invoice = await tx.dfUploadedInvoice.create({
        data: {
          traceNumber: trace,
          vendorId,
          fileName: file.uploadedInvoiceFileName,
          storedName: file.uploadedInvoiceStoredName,
          mimeType: file.uploadedInvoiceMimeType,
          uploadedAt: file.uploadedInvoiceAt,
          units,
          total,
          challans: { create: ids.map((challanId) => ({ challanId })) },
        },
      });
      await tx.dfChallan.updateMany({
        where: { id: { in: ids }, vendorId },
        data: { invoiceTraceNumber: trace, ...file },
      });
      for (const lineId of lineIds) {
        const line = challans.flatMap((challan) => challan.manifestLines).find((item) => item.id === lineId);
        if (!line) continue;
        const changed = await tx.dfManifestLine.updateMany({
          where: { id: lineId, invoicedQty: line.invoicedQty, verifiedQty: line.verifiedQty },
          data: { invoicedQty: line.verifiedQty },
        });
        if (changed.count !== 1) throw badRequest('Some verified pieces were invoiced just now. Refresh and try again.');
      }
      return invoice;
    });
    res.status(201).json({ invoiceTraceNumber: trace, challans: ids.length });
  }),
);

/** Uploads a corrected file for an invoice. It keeps the same invoice ID and challans. */
selfShippedRouter.post(
  '/invoices/:trace/file',
  requireRole('VENDOR'),
  raw({ type: '*/*', limit: '15mb' }),
  asyncHandler(async (req, res) => {
    const vendorId = await ownVendorId(req);
    if (!vendorId) throw forbidden('Only the vendor can upload an invoice');
    const invoice = await prisma.dfUploadedInvoice.findFirst({ where: { vendorId, traceNumber: String(req.params.trace) } });
    if (!invoice) throw notFound('Invoice not found');
    const file = await saveInvoice(req.body, req.query.filename);
    await prisma.$transaction(async (tx) => {
      await tx.dfUploadedInvoice.update({
        where: { id: invoice.id },
        data: { fileName: file.uploadedInvoiceFileName, storedName: file.uploadedInvoiceStoredName, mimeType: file.uploadedInvoiceMimeType, uploadedAt: file.uploadedInvoiceAt },
      });
      await tx.dfChallan.updateMany({
        where: { vendorId, invoiceTraceNumber: invoice.traceNumber },
        data: file,
      });
    });
    res.json({ ok: true });
  }),
);

selfShippedRouter.post(
  '/challans/:id/seal',
  requireRole('VENDOR'),
  raw({ type: '*/*', limit: '10mb' }),
  asyncHandler(async (req, res) => {
    const challan = await vendorChallan(req);
    if (challan.model === 'CENTRALISED' && (!challan.receivedAt || challan.status === 'NOT_RECEIVED')) {
      throw badRequest('Upload the seal or signature after the AFK warehouse accepts your quantity.');
    }
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('No file received');
    const kind = fileKind(req.body);
    // One upload for the seal or signature. It is printed on the challan.
    if (!kind || (kind.ext !== 'png' && kind.ext !== 'jpg')) throw badRequest('Upload the seal or signature as a PNG or JPG image.');
    const fileName = path.basename(String(req.query.filename ?? `seal.${kind.ext}`)).slice(0, 200);
    const storedName = `seal-${challan.id}-${randomUUID()}.${kind.ext}`;
    await mkdir(UPLOAD_DIR, { recursive: true });
    const file = path.join(UPLOAD_DIR, storedName);
    await writeFile(file, req.body);
    if (!(await canReadChallanImage(file))) {
      await unlink(file).catch(() => {});
      throw badRequest('This image could not be read. Upload a clear PNG or JPG image of the seal or signature.');
    }
    await prisma.dfChallan.update({
      where: { id: challan.id },
      data: {
        // The seal completes a Centralised challan, so it carries today's date.
        ...(challan.status === 'AWAITING_SEAL'
          ? { status: 'CONFIRMED', challanDate: new Date(`${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}T00:00:00.000Z`) }
          : {}),
        sealFileName: fileName,
        sealStoredName: storedName,
        sealMimeType: kind.mime,
        sealUploadedAt: new Date(),
        // Replaces a signature uploaded separately earlier.
        signatureFileName: null,
        signatureStoredName: null,
        signatureMimeType: null,
        signatureUploadedAt: null,
      },
    });
    res.json({ ok: true, fileName });
  }),
);

async function sendStored(req: Request, res: Parameters<Parameters<typeof asyncHandler>[0]>[1], kind: 'invoice' | 'seal' | 'signature') {
  const own = await ownVendorId(req);
  const challan = await prisma.dfChallan.findFirst({
    where: { id: String(req.params.id), ...(own ? { vendorId: own } : {}) },
  });
  if (!challan) throw notFound('Challan not found');
  const stored = kind === 'invoice' ? challan.uploadedInvoiceStoredName : kind === 'signature' ? challan.signatureStoredName : challan.sealStoredName;
  const fileName = kind === 'invoice' ? challan.uploadedInvoiceFileName : kind === 'signature' ? challan.signatureFileName : challan.sealFileName;
  const mime = kind === 'invoice' ? challan.uploadedInvoiceMimeType : kind === 'signature' ? challan.signatureMimeType : challan.sealMimeType;
  if (!stored) {
    throw notFound(kind === 'invoice'
      ? 'No invoice has been uploaded for this challan'
      : kind === 'signature'
        ? 'No signature has been uploaded for this challan'
        : 'No seal has been uploaded for this challan');
  }
  const file = path.join(UPLOAD_DIR, path.basename(stored));
  try {
    await access(file);
  } catch {
    throw notFound('The uploaded file could not be found');
  }
  res.setHeader('Content-Type', mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${(fileName || stored).replace(/"/g, '')}"`);
  createReadStream(file).pipe(res);
}

selfShippedRouter.get('/challans/:id/invoice', asyncHandler((req, res) => sendStored(req, res, 'invoice')));

selfShippedRouter.get(
  '/invoices/:trace/file',
  asyncHandler(async (req, res) => {
    const own = await ownVendorId(req);
    const invoice = await prisma.dfUploadedInvoice.findFirst({
      where: { traceNumber: String(req.params.trace), ...(own ? { vendorId: own } : {}) },
    });
    if (!invoice) throw notFound('Invoice not found');
    const file = path.join(UPLOAD_DIR, path.basename(invoice.storedName));
    try {
      await access(file);
    } catch {
      throw notFound('The uploaded file could not be found');
    }
    res.setHeader('Content-Type', invoice.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${invoice.fileName.replace(/"/g, '')}"`);
    createReadStream(file).pipe(res);
  }),
);
selfShippedRouter.get('/challans/:id/seal', asyncHandler((req, res) => sendStored(req, res, 'seal')));
selfShippedRouter.get('/challans/:id/signature', asyncHandler((req, res) => sendStored(req, res, 'signature')));
