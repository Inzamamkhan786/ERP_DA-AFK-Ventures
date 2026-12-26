import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { prisma } from '../../shared/db.js';
import { badRequest } from '../../shared/errors.js';

const idKey = (value: string | null | undefined) => (value ?? '').trim().toUpperCase();
const skuKey = (value: string | null | undefined) => idKey(value).replace(/[\s_]+/g, '-');

/** Excel sometimes prefixes text cells with a backtick. */
export function cleanSheetValue(value: string) {
  return value.replace(/^[`'"]+|[`'"]+$/g, '').trim();
}

/**
 * The vendor sheet stores the order as Reference Code `406-3986096-0376344:TV9dYnCzr`.
 * Amazon may send the short ID `TV9dYnCzr`, or the same Reference Code. Keep the short ID.
 */
export function shortOrderId(value: string) {
  const text = cleanSheetValue(value);
  if (!text) return '';
  const parts = text.split(':').map((part) => cleanSheetValue(part)).filter(Boolean);
  if (parts.length < 2) return text;
  const last = parts[parts.length - 1]!;
  return /^\d+$/.test(last) && parts.length >= 3 ? parts[parts.length - 2]! : last;
}

function looksLikeShortOrderId(value: string) {
  return Boolean(value) && !value.includes('-') && !value.includes(':');
}

function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'object') {
    if ('result' in value) return cellText(value.result as ExcelJS.CellValue);
    if ('text' in value) return String(value.text).trim();
    if ('richText' in value) return value.richText.map((part) => part.text).join('').trim();
    return '';
  }
  return String(value).trim();
}

/** Tracking IDs can arrive as Excel numbers or scientific notation. Keep the full digit string. */
function trackingText(value: string) {
  const text = cleanSheetValue(value);
  if (/^\d+\.0+$/.test(text)) return text.replace(/\.0+$/, '');
  if (/^\d+(\.\d+)?e\+\d+$/i.test(text)) {
    const number = Number(text);
    if (Number.isSafeInteger(number)) return String(number);
  }
  return text;
}

async function loadSheetWorkbook(buffer: Buffer, fileName: string, kind: string) {
  if (buffer.subarray(0, 4).toString('latin1') === '%PDF') {
    throw badRequest(`Upload the ${kind} as Excel or CSV.`);
  }
  const workbook = new ExcelJS.Workbook();
  const csv = /\.csv$/i.test(fileName) || (!/\.xlsx$/i.test(fileName) && buffer.subarray(0, 2).toString('latin1') !== 'PK');
  try {
    if (csv) await workbook.csv.read(Readable.from(buffer));
    else await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    throw badRequest(`Could not read this file. Upload the ${kind} as Excel or CSV.`);
  }
  return workbook;
}

function headerKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export interface AmazonOrderRow {
  rowNumber: number;
  orderId: string;
  trackingId: string;
  sku: string;
  asin: string;
  qty: number;
  invoiceId: string;
}

/** Reads the Amazon Dropship orders file Admin downloads. It needs Order ID, Tracking ID, Item Quantity, and SKU or ASIN. */
export async function parseAmazonOrders(buffer: Buffer, fileName: string) {
  if (!/\.(xlsx|csv)$/i.test(fileName) && buffer.subarray(0, 2).toString('latin1') !== 'PK') {
    throw badRequest('Upload the Amazon orders file as Excel or CSV.');
  }
  const workbook = await loadSheetWorkbook(buffer, fileName, 'Amazon orders file');

  for (const sheet of workbook.worksheets) {
    let headerRow = 0;
    let columns = new Map<string, number>();
    const limit = Math.min(sheet.rowCount, 10);
    for (let rowNumber = 1; rowNumber <= limit; rowNumber += 1) {
      const found = new Map<string, number>();
      sheet.getRow(rowNumber).eachCell((cell, col) => {
        const key = headerKey(cellText(cell.value));
        if (key && !found.has(key)) found.set(key, col);
      });
      const hasOrder = found.has('orderid') || found.has('referencecode') || found.has('suborderno');
      if (hasOrder && found.has('trackingid') && (found.has('itemquantity') || found.has('quantity')) && (found.has('sku') || found.has('asin'))) {
        headerRow = rowNumber;
        columns = found;
        break;
      }
    }
    if (!headerRow) continue;

    const get = (row: ExcelJS.Row, ...names: string[]) => {
      for (const name of names) {
        const col = columns.get(name);
        if (!col) continue;
        const text = cellText(row.getCell(col).value);
        if (text) return text;
      }
      return '';
    };

    const rows: AmazonOrderRow[] = [];
    let skipped = 0;
    for (let rowNumber = headerRow + 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber);
      const fromOrder = shortOrderId(get(row, 'orderid'));
      const fromReference = shortOrderId(get(row, 'referencecode', 'suborderno'));
      const orderId = looksLikeShortOrderId(fromOrder) ? fromOrder : (looksLikeShortOrderId(fromReference) ? fromReference : fromOrder || fromReference);
      const trackingId = trackingText(get(row, 'trackingid'));
      const sku = cleanSheetValue(get(row, 'sku', 'vendorcode'));
      const asin = cleanSheetValue(get(row, 'asin'));
      const qtyText = get(row, 'itemquantity', 'quantity', 'qty');
      const invoiceId = cleanSheetValue(get(row, 'invoiceid', 'invoiceno', 'invoicenumber'));
      if (!orderId && !trackingId && !sku && !asin) continue;
      const qty = Number(qtyText.replace(/,/g, ''));
      if (!orderId || !Number.isInteger(qty) || qty < 1 || (!sku && !asin)) {
        skipped += 1;
        continue;
      }
      rows.push({ rowNumber, orderId, trackingId, sku, asin, qty, invoiceId });
    }
    return { sheetName: sheet.name, rows, skipped };
  }

  throw badRequest('This file does not have the Amazon orders columns. It needs Order ID, SKU, ASIN, Item Quantity, and Tracking ID.');
}

/** Reads the EasyEcom-style Self-Shipped sheet. Order ID is taken from Reference Code. */
export async function parseSelfShippedSheet(buffer: Buffer, fileName: string) {
  if (!/\.(xlsx|csv)$/i.test(fileName) && buffer.subarray(0, 2).toString('latin1') !== 'PK') {
    throw badRequest('Upload the Self-Shipped sheet as Excel or CSV.');
  }
  const workbook = await loadSheetWorkbook(buffer, fileName, 'Self-Shipped sheet');

  for (const sheet of workbook.worksheets) {
    let headerRow = 0;
    let columns = new Map<string, number>();
    const limit = Math.min(sheet.rowCount, 10);
    for (let rowNumber = 1; rowNumber <= limit; rowNumber += 1) {
      const found = new Map<string, number>();
      sheet.getRow(rowNumber).eachCell((cell, col) => {
        const key = headerKey(cellText(cell.value));
        if (key && !found.has(key)) found.set(key, col);
      });
      if (found.has('referencecode') && found.has('sku') && (found.has('itemquantity') || found.has('quantity'))) {
        headerRow = rowNumber;
        columns = found;
        break;
      }
    }
    if (!headerRow) continue;

    const get = (row: ExcelJS.Row, ...names: string[]) => {
      for (const name of names) {
        const col = columns.get(name);
        if (!col) continue;
        const text = cellText(row.getCell(col).value);
        if (text) return text;
      }
      return '';
    };

    const rows: {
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
    }[] = [];
    let skipped = 0;
    for (let rowNumber = headerRow + 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber);
      const reference = get(row, 'referencecode', 'suborderno');
      const orderId = shortOrderId(reference);
      const sku = cleanSheetValue(get(row, 'sku', 'marketplacesku'));
      const qtyText = get(row, 'itemquantity', 'quantity', 'qty');
      if (!reference && !sku) continue;
      const qty = Number(qtyText.replace(/,/g, ''));
      if (!orderId || !sku || !Number.isInteger(qty) || qty < 1) {
        skipped += 1;
        continue;
      }
      rows.push({
        rowNumber,
        orderDate: parseSheetDate(get(row, 'orderdate', 'importdate')),
        orderId,
        asin: '',
        whName: '',
        sku,
        masterSku: '',
        category: cleanSheetValue(get(row, 'category')),
        qty,
        trackingId: trackingText(get(row, 'courierawbno', 'awbno', 'trackingid')),
      });
    }
    return { sheetName: sheet.name, rows, skipped };
  }

  throw badRequest('Upload the Self-Shipped sheet. It needs Reference Code, SKU, and Item Quantity.');
}

function parseSheetDate(text: string): Date | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (iso) {
    const date = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const dmy = /^(\d{1,2})-(\d{1,2})-(\d{4})/.exec(text);
  if (!dmy) return null;
  const date = new Date(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])));
  return Number.isNaN(date.getTime()) ? null : date;
}

type PoolRow = {
  orderId: string;
  trackingId: string;
  sku: string;
  asin: string;
  qtyLeft: number;
  invoiceId: string;
};

function sameItem(line: { sku: string; asin: string | null }, amazon: PoolRow) {
  const skuMatch = Boolean(line.sku && amazon.sku && skuKey(line.sku) === skuKey(amazon.sku));
  const asinMatch = Boolean(line.asin && amazon.asin && idKey(line.asin) === idKey(amazon.asin));
  return skuMatch || asinMatch;
}

function trackingFits(lineTracking: string | null, amazonTracking: string) {
  const line = idKey(cleanSheetValue(lineTracking ?? ''));
  const amazon = idKey(cleanSheetValue(amazonTracking));
  // Match Courier AWB / Tracking ID when both sides have one. Otherwise match on order ID.
  if (!line || !amazon) return true;
  return line === amazon;
}

function takeQty(pool: PoolRow[], line: { orderId: string; trackingId: string | null; sku: string; asin: string | null }, want: number) {
  let taken = 0;
  const invoiceIds: string[] = [];
  for (const amazon of pool) {
    if (taken >= want) break;
    if (amazon.qtyLeft < 1) continue;
    if (amazon.orderId !== idKey(shortOrderId(line.orderId))) continue;
    if (!trackingFits(line.trackingId, amazon.trackingId)) continue;
    if (!sameItem(line, amazon)) continue;
    const qty = Math.min(want - taken, amazon.qtyLeft);
    amazon.qtyLeft -= qty;
    taken += qty;
    if (amazon.invoiceId && !invoiceIds.includes(amazon.invoiceId)) invoiceIds.push(amazon.invoiceId);
  }
  return { taken, invoiceIds };
}

function joinInvoiceIds(...groups: string[][]) {
  const ids: string[] = [];
  for (const group of groups) {
    for (const id of group) {
      if (id && !ids.includes(id)) ids.push(id);
    }
  }
  return ids.length ? ids.join(', ') : null;
}

function remarkFor(line: { orderId: string; trackingId: string | null; sku: string; asin: string | null; qty: number }, pool: PoolRow[], matched: number) {
  if (matched >= line.qty) return null;
  const sameOrder = pool.filter((amazon) => amazon.orderId === idKey(shortOrderId(line.orderId)));
  if (!sameOrder.length) return 'This order is not in the Amazon orders.';
  const sameTracking = sameOrder.filter((amazon) => trackingFits(line.trackingId, amazon.trackingId));
  if (!sameTracking.length) return 'Tracking ID does not match the Amazon order.';
  if (!sameTracking.some((amazon) => sameItem(line, amazon))) return 'SKU or ASIN does not match the Amazon order.';
  if (matched > 0) return `Over-pieced: Amazon confirms ${matched} of ${line.qty} pieces.`;
  return 'Amazon quantity for this order is already used by another challan row.';
}

/** Matches every Self-Shipped challan order against all Amazon files Admin has uploaded. */
export async function verifySelfShippedOrders() {
  const [amazonLines, manifestLines] = await Promise.all([
    prisma.dfAmazonLine.findMany({ select: { orderId: true, trackingId: true, sku: true, asin: true, qty: true, invoiceId: true } }),
    prisma.dfManifestLine.findMany({
      where: { challanId: { not: null } },
      orderBy: [{ invoicedQty: 'desc' }, { orderId: 'asc' }, { rowNumber: 'asc' }],
      select: { id: true, orderId: true, trackingId: true, sku: true, asin: true, qty: true, invoicedQty: true },
    }),
  ]);

  if (!amazonLines.length) {
    await prisma.dfManifestLine.updateMany({
      where: { challanId: { not: null }, invoicedQty: 0 },
      data: { verifiedQty: 0, verifyRemark: null, verifiedAt: null, invoiceId: null },
    });
    return { verifiedPieces: 0, overpiecedPieces: 0, orders: manifestLines.length };
  }

  const pool: PoolRow[] = amazonLines.map((line) => ({
    orderId: idKey(shortOrderId(line.orderId)),
    trackingId: idKey(cleanSheetValue(line.trackingId ?? '')),
    sku: line.sku ?? '',
    asin: line.asin ?? '',
    qtyLeft: line.qty,
    invoiceId: (line.invoiceId ?? '').trim(),
  }));

  // Snapshot remaining Amazon quantity before allocation, so remarks can explain a mismatch.
  const remarkPool = pool.map((row) => ({ ...row }));
  const now = new Date();
  let verifiedPieces = 0;
  let overpiecedPieces = 0;

  const reservedInvoiceIds = new Map<string, string[]>();
  for (const line of manifestLines) {
    // Pieces already invoiced keep their Amazon quantity reserved.
    if (line.invoicedQty > 0) reservedInvoiceIds.set(line.id, takeQty(pool, line, line.invoicedQty).invoiceIds);
  }

  for (const line of manifestLines) {
    const already = Math.min(line.invoicedQty, line.qty);
    const taken = takeQty(pool, line, line.qty - already);
    const matched = already + taken.taken;
    const verifiedQty = Math.min(line.qty, Math.max(line.invoicedQty, matched));
    const remark = remarkFor(line, remarkPool, matched);
    verifiedPieces += verifiedQty;
    overpiecedPieces += Math.max(0, line.qty - verifiedQty);
    await prisma.dfManifestLine.update({
      where: { id: line.id },
      data: {
        verifiedQty,
        verifyRemark: verifiedQty >= line.qty ? null : remark,
        verifiedAt: verifiedQty > 0 ? now : null,
        invoiceId: verifiedQty > 0 ? joinInvoiceIds(reservedInvoiceIds.get(line.id) ?? [], taken.invoiceIds) : null,
      },
    });
  }

  return { verifiedPieces, overpiecedPieces, orders: manifestLines.length };
}

export function invoiceableQty(line: { verifiedQty: number; invoicedQty: number }) {
  return Math.max(0, line.verifiedQty - line.invoicedQty);
}

/** A Self-Shipped challan is ready only when every item on it is fully verified. */
export function challanReadyToInvoice(lines: { qty: number; verifiedQty: number; invoicedQty: number }[]) {
  return lines.length > 0
    && lines.every((line) => line.verifiedQty >= line.qty)
    && lines.some((line) => invoiceableQty(line) > 0);
}
