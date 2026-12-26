import { Router } from 'express';
import type { Request } from 'express';
import ExcelJS from 'exceljs';
import { prisma } from '../../shared/db.js';
import { badRequest, forbidden } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole } from '../../shared/middleware.js';
import { round2 } from '../../shared/df-documents.js';
import { withGst } from '../../shared/vendor-payments.js';

export const inwardReportRouter = Router();

inwardReportRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'WAREHOUSE', 'ACCOUNTS', 'VENDOR'));

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const vendorLabel = (vendor: { name: string; warehouseName: string | null }) => vendor.warehouseName || vendor.name;
const dfGstOf = (value: unknown) => (value === null || value === undefined ? 5 : Number(value));

function poGstOf(po: { vendorSnapshot: unknown; vendor: { gstPercent: unknown } }) {
  const snap = po.vendorSnapshot as { gstPercent?: number | null } | null;
  if (snap && 'gstPercent' in snap) return snap.gstPercent ?? null;
  return po.vendor.gstPercent === null || po.vendor.gstPercent === undefined ? null : Number(po.vendor.gstPercent);
}

function validDate(value: string) {
  if (!DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const utc = new Date(Date.UTC(year!, month! - 1, day!));
  return utc.toISOString().slice(0, 10) === value;
}

/** Inclusive India-time day range, as UTC instants. */
function istRange(from: string, to: string) {
  const start = new Date(`${from}T00:00:00+05:30`);
  const end = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

async function scopedVendorId(req: Request) {
  if (req.user!.role === 'VENDOR') {
    if (!req.user!.vendorId) throw forbidden('This account is not linked to a vendor');
    return req.user!.vendorId;
  }
  const requested = typeof req.query.vendorId === 'string' ? req.query.vendorId : '';
  return requested || null;
}

interface ItemRow {
  key: string;
  sku: string;
  asin: string | null;
  name: string | null;
  vendor: { id: string; name: string };
  qty: number;
  receipts: number;
  amount: number | null;
  gstPercent: number | null;
}

function addItem(items: Map<string, ItemRow>, row: Omit<ItemRow, 'qty' | 'receipts' | 'amount'>, qty: number, amount: number | null) {
  const current = items.get(row.key);
  if (current) {
    current.qty += qty;
    current.receipts += 1;
    if (amount === null || current.amount === null) current.amount = null;
    else current.amount = round2(current.amount + amount);
    if (!current.asin && row.asin) current.asin = row.asin;
    if (!current.name && row.name) current.name = row.name;
    return;
  }
  items.set(row.key, { ...row, qty, receipts: 1, amount });
}

function payableOf(amount: number | null, gstPercent: number | null, kind: 'PO' | 'DF') {
  if (amount === null) return null;
  if (kind === 'DF') {
    const gst = dfGstOf(gstPercent);
    return round2(amount + (amount * gst) / 100);
  }
  return withGst(amount, gstPercent).total;
}

async function buildInwardReport(req: Request) {
  const model = String(req.query.model ?? '');
  if (model !== 'PO' && model !== 'DF') throw badRequest('Choose PO or DF');
  const from = String(req.query.from ?? '');
  const to = String(req.query.to ?? '');
  if (!validDate(from) || !validDate(to)) throw badRequest('Choose the from and to dates');
  if (from > to) throw badRequest('The from date cannot be after the to date');

  const vendorId = await scopedVendorId(req);
  const { start, end } = istRange(from, to);
  const items = new Map<string, ItemRow>();
  let receiptCount = 0;
  const showPrices = req.user!.role !== 'WAREHOUSE';
  const isVendor = req.user!.role === 'VENDOR';

  if (model === 'PO') {
    const receipts = await prisma.grn.findMany({
      where: {
        receivedAt: { gte: start, lt: end },
        ...(vendorId ? { dispatch: { vendorPo: { vendorId } } } : {}),
      },
      select: {
        dispatch: {
          select: {
            vendorPo: {
              select: {
                vendorSnapshot: true,
                vendor: { select: { gstPercent: true } },
              },
            },
          },
        },
        lines: {
          select: {
            receivedQty: true,
            allocation: {
              select: {
                whRate: true,
                vendor: { select: { id: true, name: true, warehouseName: true } },
                product: { select: { sku: true, asin: true, name: true } },
                line: { select: { sku: true, asin: true, title: true } },
              },
            },
          },
        },
      },
    });
    for (const receipt of receipts) {
      let counted = false;
      for (const line of receipt.lines) {
        if (line.receivedQty < 1) continue;
        counted = true;
        const vendor = line.allocation.vendor;
        const sku = line.allocation.line.sku || line.allocation.product.sku;
        const rate = line.allocation.whRate;
        const amount = rate === null ? null : round2(line.receivedQty * Number(rate));
        addItem(items, {
          key: `${vendor.id}|${sku}`,
          sku,
          asin: line.allocation.line.asin || line.allocation.product.asin,
          name: line.allocation.line.title || line.allocation.product.name,
          vendor: { id: vendor.id, name: vendorLabel(vendor) },
          gstPercent: poGstOf(receipt.dispatch.vendorPo),
        }, line.receivedQty, amount);
      }
      if (counted) receiptCount += 1;
    }
  } else {
    const receipts = await prisma.dfChallan.findMany({
      where: {
        model: 'CENTRALISED',
        receivedAt: { gte: start, lt: end },
        ...(vendorId ? { vendorId } : {}),
      },
      select: {
        vendor: { select: { id: true, name: true, warehouseName: true, gstPercent: true } },
        lines: {
          select: {
            masterSku: true,
            asin: true,
            receivedQty: true,
            rate: true,
          },
        },
      },
    });
    const skus = [...new Set(receipts.flatMap((receipt) => receipt.lines.map((line) => line.masterSku)))];
    const products = skus.length
      ? await prisma.product.findMany({
          where: { sku: { in: skus } },
          select: { sku: true, name: true, asin: true },
        })
      : [];
    const bySku = new Map(products.map((product) => [product.sku, product]));
    for (const receipt of receipts) {
      let counted = false;
      for (const line of receipt.lines) {
        const qty = line.receivedQty ?? 0;
        if (qty < 1) continue;
        counted = true;
        const product = bySku.get(line.masterSku);
        const amount = round2(qty * Number(line.rate));
        addItem(items, {
          key: `${receipt.vendor.id}|${line.masterSku}`,
          sku: line.masterSku,
          asin: line.asin || product?.asin || null,
          name: product?.name ?? null,
          vendor: { id: receipt.vendor.id, name: vendorLabel(receipt.vendor) },
          gstPercent: receipt.vendor.gstPercent === null ? null : Number(receipt.vendor.gstPercent),
        }, qty, amount);
      }
      if (counted) receiptCount += 1;
    }
  }

  const rows = [...items.values()].sort((a, b) => b.qty - a.qty || a.sku.localeCompare(b.sku) || a.vendor.name.localeCompare(b.vendor.name));
  const vendors = isVendor
    ? []
    : (await prisma.vendor.findMany({
        where: { isActive: true },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, warehouseName: true },
      })).map((vendor) => ({ id: vendor.id, name: vendorLabel(vendor) }));

  const pricedRows = rows.map((row) => ({
    key: row.key,
    sku: row.sku,
    asin: row.asin,
    name: row.name,
    vendor: row.vendor,
    qty: row.qty,
    receipts: row.receipts,
    amount: payableOf(row.amount, row.gstPercent, model),
    taxable: row.amount,
  }));
  const totalTaxable = pricedRows.some((row) => row.taxable === null) ? null : round2(pricedRows.reduce((sum, row) => sum + (row.taxable ?? 0), 0));
  const totalAmount = pricedRows.some((row) => row.amount === null) ? null : round2(pricedRows.reduce((sum, row) => sum + (row.amount ?? 0), 0));
  const totalGst = totalTaxable === null || totalAmount === null ? null : round2(totalAmount - totalTaxable);

  let vendorName = 'All vendors';
  if (vendorId) {
    const vendor = await prisma.vendor.findUnique({ where: { id: vendorId }, select: { name: true, warehouseName: true } });
    vendorName = vendor ? vendorLabel(vendor) : 'Selected vendor';
  }

  return {
    model: model as 'PO' | 'DF',
    from,
    to,
    showPrices,
    isVendor,
    vendorName,
    totalQty: rows.reduce((sum, row) => sum + row.qty, 0),
    itemCount: rows.length,
    receiptCount,
    totalTaxable,
    totalGst,
    totalAmount,
    items: pricedRows,
    vendors,
  };
}

inwardReportRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const report = await buildInwardReport(req);
    res.json({
      model: report.model,
      from: report.from,
      to: report.to,
      totalQty: report.totalQty,
      itemCount: report.itemCount,
      receiptCount: report.receiptCount,
      ...(report.showPrices ? { totalTaxable: report.totalTaxable, totalGst: report.totalGst, totalAmount: report.totalAmount } : {}),
      items: report.showPrices
        ? report.items.map(({ taxable: _taxable, ...row }) => row)
        : report.items.map((row) => ({ key: row.key, sku: row.sku, asin: row.asin, name: row.name, vendor: row.vendor, qty: row.qty, receipts: row.receipts })),
      vendors: report.vendors,
    });
  }),
);

/** Excel download of the same inward report, using the From and To dates on the page. */
inwardReportRouter.get(
  '/excel',
  asyncHandler(async (req, res) => {
    const report = await buildInwardReport(req);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Inward report');
    const receiptLabel = report.model === 'DF' ? 'Receipts' : 'GRNs';
    const showVendor = !report.isVendor;

    ws.columns = [
      { width: 28 },
      { width: 16 },
      { width: 54 },
      ...(showVendor ? [{ width: 22 }] : []),
      { width: 12 },
      { width: 12 },
      ...(report.showPrices ? [{ width: 16 }] : []),
    ];

    const info: [string, string | number][] = [
      ['Inward report', report.model === 'DF' ? 'Direct Fulfilment' : 'Purchase orders'],
      ['From', report.from],
      ['To', report.to],
      ['Vendor', report.vendorName],
      ['Items inward', report.itemCount],
      [receiptLabel, report.receiptCount],
      ['Total quantity', report.totalQty],
    ];
    if (report.showPrices) {
      info.push(['GST (₹)', report.totalGst ?? '']);
      info.push(['Total amount (₹)', report.totalAmount ?? '']);
    }
    for (const [label, value] of info) {
      const row = ws.addRow([label, value]);
      row.getCell(1).font = { bold: true };
    }
    ws.addRow([]);

    const head = ws.addRow([
      'SKU',
      'ASIN',
      'Item',
      ...(showVendor ? ['Vendor'] : []),
      receiptLabel,
      'Quantity',
      ...(report.showPrices ? ['Amount (₹)'] : []),
    ]);
    head.font = { bold: true };

    for (const item of report.items) {
      const row = ws.addRow([
        item.sku,
        item.asin ?? '',
        item.name ?? '',
        ...(showVendor ? [item.vendor.name] : []),
        item.receipts,
        item.qty,
        ...(report.showPrices ? [item.amount ?? ''] : []),
      ]);
      if (report.showPrices) row.getCell(showVendor ? 7 : 6).numFmt = '#,##0.00';
    }

    if (!report.items.length) {
      ws.addRow([`No ${report.model === 'DF' ? 'receipt' : 'GRN'} quantity was received between these dates.`]);
    } else {
      ws.addRow([]);
      const totalRow = ws.addRow([
        'Total',
        '',
        '',
        ...(showVendor ? [''] : []),
        report.receiptCount,
        report.totalQty,
        ...(report.showPrices ? [report.totalAmount ?? ''] : []),
      ]);
      totalRow.font = { bold: true };
      if (report.showPrices && report.totalAmount !== null) totalRow.getCell(showVendor ? 7 : 6).numFmt = '#,##0.00';
    }

    const fileName = `inward-report-${report.model}-${report.from}-to-${report.to}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }),
);
