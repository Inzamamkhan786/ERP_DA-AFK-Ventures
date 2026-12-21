import express, { Router } from 'express';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { num, parseDate, parseSheet, pick } from '../../shared/sheet.js';
import { allocate, hasPositiveProfit, offerFromLink, pickVendor, rankOffers } from '../../shared/allocation.js';
import { funnelOf } from '../../shared/fulfilment.js';
import { releaseWarehouseForOrder } from '../../shared/warehouse-stock.js';
import { createPurchaseOrders, settleWithoutPpo } from '../../shared/order-flow.js';
import { ppoEnabled } from '../../shared/settings.js';

export const purchaseOrdersRouter = Router();

purchaseOrdersRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS'));

purchaseOrdersRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const pos = await prisma.purchaseOrder.findMany({ orderBy: { createdAt: 'desc' }, include: { lines: { include: { allocations: true } } } });
    const { funnels } = await funnelOf(pos.map((p) => p.id));
    res.json({
      purchaseOrders: pos.map((po) => ({
        id: po.id,
        poNo: po.poNo,
        fileName: po.fileName,
        expectedDate: po.expectedDate,
        createdAt: po.createdAt,
        status: po.status,
        confirmedAt: po.confirmedAt,
        lineCount: po.lines.length,
        totalQty: po.lines.reduce((s, l) => s + l.qty, 0),
        totalAmount: po.lines.reduce((s, l) => s + l.qty * Number(l.unitCost), 0),
        shortLines: po.lines.filter((l) => l.allocations.reduce((n, a) => n + a.qty, 0) + l.warehouseReservedQty < l.qty).length,
        unmatchedLines: po.lines.filter((l) => !l.productId).length,
        funnel: funnels.get(po.id),
      })),
    });
  }),
);

/** Sample sheet in the marketplace's raw layout, filled with two of your own items so it imports cleanly. */
purchaseOrdersRouter.get(
  '/sample',
  asyncHandler(async (_req, res) => {
    const items = await prisma.product.findMany({ orderBy: { sku: 'asc' }, take: 2, select: { sku: true, asin: true, name: true } });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Purchase Order');
    ws.columns = [
      { header: 'ASIN', key: 'asin', width: 14 },
      { header: 'External Id', key: 'sku', width: 22 },
      { header: 'External Id Type', key: 'type', width: 16 },
      { header: 'Model Number', key: 'model', width: 18 },
      { header: 'HSN', key: 'hsn', width: 12 },
      { header: 'Title', key: 'title', width: 52 },
      { header: 'Window Type', key: 'window', width: 26 },
      { header: 'Expected date', key: 'date', width: 14 },
      { header: 'Quantity Requested', key: 'qty', width: 18 },
      { header: 'ASN quantity', key: 'asn', width: 14 },
      { header: 'Accepted quantity', key: 'accepted', width: 17 },
      { header: 'Quantity received', key: 'received', width: 17 },
      { header: 'Quantity Outstanding', key: 'outstanding', width: 20 },
      { header: 'Unit Cost', key: 'cost', width: 11 },
      { header: 'Total cost', key: 'total', width: 12 },
    ];
    ws.getRow(1).font = { bold: true };
    const rows = items.length ? items : [{ sku: 'Sample-SKU-M', asin: 'B0SAMPLE001', name: 'Sample Women Kurti ( M )' }];
    rows.forEach((item, i) => {
      const qty = 20 + i * 15;
      ws.addRow({
        asin: item.asin ?? `B0SAMPLE00${i + 1}`,
        sku: item.sku,
        type: 'SKU',
        model: item.sku,
        hsn: '62114290',
        title: item.name ?? item.sku,
        window: 'Delivery window (Prepaid)',
        date: '11/29/2026',
        qty,
        accepted: qty,
        outstanding: qty,
        cost: 300,
        total: qty * 300,
      });
    });

    const help = wb.addWorksheet('Instructions');
    help.getColumn(1).width = 120;
    [
      'This is the marketplace\'s raw purchase order layout. Upload the file exactly as the marketplace sends it; the first sheet is read.',
      'External Id (the SKU) is matched to Item SKU in Items; a SKU that is not in Items stays unallocated. ASIN is used when the SKU is not found.',
      'The highest-profit vendor receives a request for the full quantity. After their reply, any remaining units go to the next vendor.',
      'If two vendors share the same Wh TP, the shorter TAT wins. If TAT also matches, the larger inventory wins. If inventory also matches, Admin selects the vendor.',
      'If no active offer gives positive profit, the line stays unassigned for review. Unit Cost does not determine eligibility.',
      'Expected date is read as month/day/year (11/29/2026), or yyyy-mm-dd. You type the Amazon PO number in when you upload.',
      'All the other columns are kept and shown on the sales order page.',
    ].forEach((line) => help.addRow([line]));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="sales-order-sample-sheet.xlsx"');
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }),
);

const manualOrderSchema = z.object({
  poNo: z.string().trim().min(1).max(100),
  expectedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  lines: z.array(z.object({
    sku: z.string().trim().min(1),
    qty: z.number().int().positive(),
    unitCost: z.number().finite().min(0),
  })).min(1),
});

/** Create a sales order without a spreadsheet. It follows the same vendor ranking rules as an import. */
purchaseOrdersRouter.post(
  '/manual',
  requireRole('ADMIN', 'PURCHASE', 'SALES'),
  validate(manualOrderSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof manualOrderSchema>;
    const skus = body.lines.map((line) => line.sku.toLowerCase());
    if (new Set(skus).size !== skus.length) throw badRequest('List each SKU only once');
    const existingOrder = await prisma.purchaseOrder.findUnique({ where: { poNo: body.poNo } });
    if (existingOrder) {
      throw conflict(`A sales order with the number ${body.poNo} already exists`);
    }

    const expectedDate = body.expectedDate ? new Date(`${body.expectedDate}T00:00:00.000Z`) : null;
    if (expectedDate && (Number.isNaN(expectedDate.getTime()) || expectedDate.toISOString().slice(0, 10) !== body.expectedDate)) {
      throw badRequest('Enter a valid expected date');
    }

    const products = await prisma.product.findMany({
      where: { OR: body.lines.map((line) => ({ sku: { equals: line.sku, mode: 'insensitive' as const } })) },
      include: { vendors: { include: { vendor: { select: { isActive: true, tatDays: true } } } } },
    });
    const bySku = new Map(products.map((product) => [product.sku.toLowerCase(), product]));
    const unknownSkus: string[] = [];
    const skusWithoutVendors: string[] = [];

    for (const line of body.lines) {
      const product = bySku.get(line.sku.toLowerCase());
      if (!product) {
        unknownSkus.push(line.sku);
      } else if (!product.vendors.some((link) => link.vendor.isActive)) {
        skusWithoutVendors.push(line.sku);
      }
    }

    if (unknownSkus.length) {
      throw badRequest(`Add these SKUs in Items before creating the sales order: ${listOf(unknownSkus)}`);
    }
    if (skusWithoutVendors.length) {
      throw badRequest(`These SKUs have no active vendor: ${listOf(skusWithoutVendors)}`);
    }

    const prepared = body.lines.map((line) => {
      const product = bySku.get(line.sku.toLowerCase())!;
      const activeVendors = product.vendors.filter((vendorLink) => vendorLink.vendor.isActive);
      const offers = activeVendors.map((vendorLink) => offerFromLink(vendorLink));
      const result = allocate(line.qty, offers, product.afkRate === null ? null : Number(product.afkRate));
      return { line, product, allocations: result.allocations };
    });

    const created = await prisma.$transaction(async (tx) => {
      const order = await tx.purchaseOrder.create({ data: { poNo: body.poNo, fileName: 'Manual entry', expectedDate, createdById: req.user!.id } });
      for (const entry of prepared) {
        const line = await tx.purchaseOrderLine.create({ data: {
          poId: order.id, productId: entry.product.id, sku: entry.product.sku, asin: entry.product.asin,
          title: entry.product.name, qty: entry.line.qty, unitCost: entry.line.unitCost, expectedDate,
        } });
        for (const allocation of entry.allocations) {
          await tx.purchaseOrderAllocation.create({ data: {
            lineId: line.id,
            productId: entry.product.id,
            vendorId: allocation.vendorId,
            qty: allocation.qty,
            whRate: allocation.whRate,
          } });
        }
      }
      return order;
    });
    await prisma.$transaction((tx) => settleWithoutPpo(tx, created.id, req.user!.id));
    res.status(201).json({ id: created.id, lines: body.lines.length });
  }),
);

purchaseOrdersRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const po = await prisma.purchaseOrder.findUnique({
      where: { id: String(req.params.id) },
      include: {
        lines: {
          orderBy: { sku: 'asc' },
          include: {
            allocations: {
              include: { vendor: { select: { id: true, name: true, warehouseName: true } } },
            },
          },
        },
      },
    });
    if (!po) throw notFound('Sales order not found');
    // the purchase orders made from this sales order, so the page can warn before it is deleted
    const vendorPos = await prisma.vendorPo.findMany({
      where: { salesOrderId: po.id },
      orderBy: { seq: 'asc' },
      include: { vendor: { select: { name: true, warehouseName: true } } },
    });
    const { funnels, pos: progress } = await funnelOf([po.id]);
    // every vendor that can supply each line's SKU, cheapest first, for the "change vendor" suggestions
    const productIds = [...new Set(po.lines.map((l) => l.productId).filter((x): x is string => !!x))];
    const links = await prisma.productVendor.findMany({
      where: { productId: { in: productIds }, vendor: { isActive: true } },
      include: { vendor: { select: { id: true, name: true, warehouseName: true, tatDays: true } } },
    });
    const products = new Map((await prisma.product.findMany({
      where: { id: { in: productIds } }, select: { id: true, name: true, asin: true, afkRate: true, warehouseQty: true },
    })).map((p) => [p.id, p]));
    const lines = po.lines.map((line) => {
      const product = line.productId ? products.get(line.productId) : null;
      const afkRate = product?.afkRate == null ? null : Number(product.afkRate);
      const options = rankOffers(links.filter((link) => link.productId === line.productId).map((link) => {
        const offer = offerFromLink(link);
        return {
          vendorId: link.vendorId, name: link.vendor.name, warehouseName: link.vendor.warehouseName,
          whRate: offer.whRate, position: link.position, tatDays: offer.tatDays, inventory: offer.inventory,
          eligible: hasPositiveProfit(afkRate, offer.whRate),
        };
      }));
      return {
        ...line,
        title: line.title || product?.name || null,
        asin: line.asin || product?.asin || null,
        afkRate,
        warehouseQty: product?.warehouseQty ?? 0,
        options,
        needsVendorPick: false,
      };
    });
    const segregationRequests = await prisma.segregationRequest.findMany({
      where: { salesOrderId: po.id },
      orderBy: { sentAt: 'asc' },
      include: {
        vendor: { select: { id: true, name: true, warehouseName: true } },
        line: { select: { sku: true } },
      },
    });
    for (const line of lines) {
      const asked = new Set(segregationRequests.filter((r) => r.lineId === line.id).map((r) => r.vendor.id));
      const remaining = line.qty - line.warehouseReservedQty - line.allocations.reduce((n, a) => n + a.qty, 0);
      const open = (line.options ?? []).filter((option) => option.eligible && !asked.has(option.vendorId));
      line.needsVendorPick = remaining > 0 && pickVendor(open, line.afkRate).manual;
    }
    res.json({
      purchaseOrder: { ...po, lines },
      segregationRequests,
      vendorPos: vendorPos.map((vendorPo) => ({
        id: vendorPo.id,
        number: vendorPo.number,
        vendor: vendorPo.vendor.warehouseName || vendorPo.vendor.name,
        status: vendorPo.status,
        progress: progress.get(vendorPo.id) ?? null,
      })),
      funnel: funnels.get(po.id),
    });
  }),
);

/**
 * Change who supplies a line and how much. Only while the sales order is unconfirmed, because confirming turns the
 * allocations into purchase orders. The quantities must add up to the line's requested quantity.
 */
purchaseOrdersRouter.put(
  '/:id/lines/:lineId/allocations',
  requireRole('ADMIN', 'PURCHASE', 'SALES'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const lineId = String(req.params.lineId);
    const line = await prisma.purchaseOrderLine.findFirst({ where: { id: lineId, poId: id }, include: { po: { select: { status: true } } } });
    if (!line) throw notFound('Order line not found');
    if (line.po.status !== 'UNCONFIRMED') throw conflict('This sales order is already confirmed, so its vendors can no longer be changed');
    if (await prisma.segregationRequest.count({ where: { lineId } })) throw conflict('This SKU has already been sent to vendors');
    if (!line.productId) throw badRequest('This SKU is not in Items, so it has no vendors to choose from');

    const given: unknown = req.body?.allocations;
    if (!Array.isArray(given) || !given.length) throw badRequest('Choose at least one vendor');
    const merged = new Map<string, number>();
    for (const g of given) {
      const vendorId = String(g?.vendorId ?? '');
      const qty = Number(g?.qty);
      if (!vendorId || !Number.isInteger(qty) || qty <= 0) throw badRequest('Each vendor needs a whole quantity above zero');
      merged.set(vendorId, (merged.get(vendorId) ?? 0) + qty);
    }
    const total = [...merged.values()].reduce((n, q) => n + q, 0);
    const needFromVendors = line.qty - line.warehouseReservedQty;
    if (total > needFromVendors) {
      throw badRequest(
        line.warehouseReservedQty
          ? `The quantities add up to ${total}, but only ${needFromVendors} are needed from vendors (${line.warehouseReservedQty} already covered from AFK warehouse)`
          : `The quantities add up to ${total}, but only ${line.qty} are needed`,
      );
    }

    const links = await prisma.productVendor.findMany({
      where: { productId: line.productId, vendorId: { in: [...merged.keys()] }, vendor: { isActive: true } },
      include: { product: { select: { afkRate: true } } },
    });
    if (links.length !== merged.size) throw badRequest('One of the vendors does not supply this SKU or is disabled');
    if (links.some((l) => !hasPositiveProfit(Number(l.product.afkRate), Number(l.whRate)))) {
      throw badRequest('A vendor can be used only when their price is above zero and below the AFK selling price.');
    }
    await prisma.$transaction([
      prisma.purchaseOrderAllocation.deleteMany({ where: { lineId } }),
      ...links.map((link) => prisma.purchaseOrderAllocation.create({
        data: {
          lineId,
          productId: line.productId!,
          vendorId: link.vendorId,
          qty: merged.get(link.vendorId)!,
          whRate: link.whRate,
        },
      })),
    ]);
    await prisma.$transaction((tx) => settleWithoutPpo(tx, id, req.user!.id));
    res.json({ ok: true });
  }),
);

/** A linked SKU with no profitable offer is reviewable, not an upload blocker. */
type Problem = 'not-in-items' | 'no-vendor' | 'no-positive-profit' | 'manual-vendor';

/** "A, B, C and 4 more", so a long list of SKUs still fits in one message. */
function listOf(skus: string[], max = 5): string {
  if (skus.length <= max) {
    return skus.join(', ');
  }
  return `${skus.slice(0, max).join(', ')} and ${skus.length - max} more`;
}

/**
 * Reads a marketplace order sheet and works out, without saving anything, what each line would become: its item,
 * the cheapest eligible offer and the reason for any unassigned quantity.
 */
async function analyse(buffer: Buffer, fileName: string) {
  const rows = await parseSheet(buffer, fileName);
  const products = await prisma.product.findMany({
    select: {
      id: true,
      sku: true,
      asin: true,
      name: true,
      afkRate: true,
      vendors: {
        select: {
          vendorId: true,
          whRate: true,
          position: true,
          inventory: true,
          vendor: { select: { name: true, warehouseName: true, isActive: true, tatDays: true } },
        },
      },
    },
  });
  const bySku = new Map(products.map((p) => [p.sku.toLowerCase(), p]));
  const byAsin = new Map(products.filter((p) => p.asin).map((p) => [p.asin!.toLowerCase(), p]));
  const lines = rows.flatMap((row) => {
    const sku = pick(row, 'external id', 'item sku', 'vendor sku', 'sku');
    const asin = pick(row, 'asin');
    const qty = num(pick(row, 'quantity requested', 'qty', 'quantity'));
    if (!sku && !asin) {
      return [];
    }
    if (!(qty > 0)) {
      return [];
    }

    const unitCost = num(pick(row, 'unit cost', 'rate'));
    const whole = (...names: string[]) => {
      const text = pick(row, ...names);
      const value = text ? num(text) : Number.NaN;
      return Number.isNaN(value) ? null : Math.round(value);
    };
    const product = bySku.get(sku.toLowerCase()) ?? byAsin.get(asin.toLowerCase());
    const offers = (product?.vendors ?? []).filter((vendorLink) => vendorLink.vendor.isActive);
    const afkRate = product?.afkRate == null ? null : Number(product.afkRate);

    const rankedOffers = offers.map((vendorLink) => offerFromLink(vendorLink));
    const picked = allocate(Math.round(qty), rankedOffers, afkRate);
    const { allocations } = picked;

    let problem: Problem | null = null;
    if (!product) {
      problem = 'not-in-items';
    } else if (!offers.length) {
      problem = 'no-vendor';
    } else if (!offers.some((offer) => hasPositiveProfit(afkRate, offer.whRate === null ? null : Number(offer.whRate)))) {
      problem = 'no-positive-profit';
    } else if (picked.manual) {
      problem = 'manual-vendor';
    }

    const chosenVendor = offers.find((offer) => offer.vendorId === allocations[0]?.vendorId)?.vendor;
    return [
      {
        fields: {
          sku: sku || asin,
          asin: asin || product?.asin || null,
          title: pick(row, 'title') || product?.name || null,
          hsn: pick(row, 'hsn') || null,
          externalIdType: pick(row, 'external id type') || null,
          modelNumber: pick(row, 'model number') || null,
          windowType: pick(row, 'window type') || null,
          expectedDate: parseDate(pick(row, 'expected date')),
          asnQty: whole('asn quantity'),
          acceptedQty: whole('accepted quantity'),
          receivedQty: whole('quantity received'),
          outstandingQty: whole('quantity outstanding'),
          qty: Math.round(qty),
          unitCost: Number.isNaN(unitCost) ? 0 : unitCost,
        },
        product,
        afkRate,
        allocations,
        // sales order screens show where the goods come from: the vendor's warehouse (its name if no warehouse is set)
        vendorName: chosenVendor ? chosenVendor.warehouseName || chosenVendor.name : null,
        problem,
      },
    ];
  });
  const skusWith = (p: Problem) => [...new Set(lines.filter((l) => l.problem === p).map((l) => l.fields.sku))];
  return {
    lines,
    expectedDate: rows.map((r) => parseDate(pick(r, 'expected date'))).find(Boolean) ?? null,
    notInItems: skusWith('not-in-items'),
    noVendor: skusWith('no-vendor'),
  };
}

/** What stops an upload, in words the team can act on; null when the sheet can go in. */
function blockerOf(a: Awaited<ReturnType<typeof analyse>>) {
  const count = a.notInItems.length + a.noVendor.length;
  if (!count) return null;
  const parts = [
    a.notInItems.length ? `Not in Items (${a.notInItems.length}): ${listOf(a.notInItems)}.` : '',
    a.noVendor.length ? `In Items but no active vendor linked (${a.noVendor.length}): ${listOf(a.noVendor)}.` : '',
  ].filter(Boolean);
  return `Not uploaded: ${count} ${count === 1 ? 'SKU has' : 'SKUs have'} no vendor. ${parts.join(' ')} Add ${count === 1 ? 'it' : 'them'} in Items with a vendor, then upload again.`;
}

/**
 * Upload a marketplace order sheet. With `preview=1` nothing is saved: the response shows every line with the vendor it
 * would go to and anything that blocks the upload. Every SKU needs an active vendor link. Lines with no profitable
 * offer are saved with their full requested quantity and no allocation.
 */
purchaseOrdersRouter.post(
  '/import',
  requireRole('ADMIN', 'PURCHASE', 'SALES'),
  express.raw({ type: '*/*', limit: '15mb' }),
  asyncHandler(async (req, res) => {
    const fileName = String(req.query.filename ?? 'upload.xlsx');
    const poNo = String(req.query.poNo ?? '').trim();
    const preview = req.query.preview === '1';
    if (!poNo) {
      throw badRequest('Enter the Amazon PO number');
    }
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      throw badRequest('No file received');
    }

    const duplicate = !!(await prisma.purchaseOrder.findUnique({ where: { poNo } }));
    if (duplicate && !preview) {
      throw conflict(`A sales order with the Amazon PO number ${poNo} already exists`);
    }

    const a = await analyse(req.body, fileName);
    if (!a.lines.length) {
      throw badRequest('No order lines found. Expected columns like External Id, ASIN, Quantity Requested, Unit Cost');
    }

    if (preview) {
      res.json({
        poNo,
        fileName,
        expectedDate: a.expectedDate,
        duplicate,
        blocker: duplicate ? `A sales order with the Amazon PO number ${poNo} already exists.` : blockerOf(a),
        notInItems: a.notInItems,
        noVendor: a.noVendor,
        lines: a.lines.map((l) => ({
          sku: l.fields.sku,
          asin: l.fields.asin,
          title: l.fields.title,
          qty: l.fields.qty,
          unitCost: l.fields.unitCost,
          afkRate: l.afkRate,
          vendor: l.vendorName,
          whRate: l.allocations[0]?.whRate ?? null,
          offers: l.allocations.map((allocation) => {
            const vendor = l.product?.vendors.find((link) => link.vendorId === allocation.vendorId)?.vendor;
            return {
              vendorId: allocation.vendorId,
              vendor: vendor?.warehouseName || vendor?.name || 'Vendor',
              qty: allocation.qty,
              whRate: allocation.whRate,
            };
          }),
          problem: l.problem,
        })),
      });
      return;
    }

    const blocker = blockerOf(a);
    if (blocker) {
      throw badRequest(blocker);
    }

    const po = await prisma.$transaction(async (tx) => {
      const created = await tx.purchaseOrder.create({ data: { poNo, fileName, expectedDate: a.expectedDate, createdById: req.user?.id } });
      for (const l of a.lines) {
        const line = await tx.purchaseOrderLine.create({ data: { ...l.fields, poId: created.id, productId: l.product?.id ?? null } });
        for (const allocation of l.allocations) {
          await tx.purchaseOrderAllocation.create({ data: {
            lineId: line.id,
            productId: l.product!.id,
            vendorId: allocation.vendorId,
            qty: allocation.qty,
            whRate: allocation.whRate,
          } });
        }
      }
      // purchase orders are not made yet: they are created when the sales order is confirmed
      return created;
    });
    await prisma.$transaction((tx) => settleWithoutPpo(tx, po.id, req.user?.id ?? null));
    res.status(201).json({ id: po.id, lines: a.lines.length });
  }),
);

/**
 * Confirm a sales order: from now on it counts as confirmed, and one purchase order per vendor that received any
 * quantity is created (as a draft) in the Purchase Orders page.
 */
purchaseOrdersRouter.post(
  '/:id/confirm',
  requireRole('ADMIN', 'PURCHASE'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const created = await prisma.$transaction(async (tx) => {
      if (!(await ppoEnabled(tx))) {
        await settleWithoutPpo(tx, id, req.user!.id);
        const order = await tx.purchaseOrder.findUnique({ where: { id }, select: { status: true } });
        if (!order) throw notFound('Sales order not found');
        if (order.status !== 'CONFIRMED') throw conflict('These SKUs still need a vendor');
        return tx.vendorPo.count({ where: { salesOrderId: id } });
      }

      const pending = await tx.segregationRequest.count({ where: { salesOrderId: id, status: 'PENDING' } });
      if (pending) {
        throw conflict('Wait for every vendor to reply before creating purchase orders');
      }

      const allocations = await tx.purchaseOrderAllocation.findMany({ where: { line: { poId: id } } });
      const requestCount = await tx.segregationRequest.count({ where: { salesOrderId: id } });
      if (allocations.length && requestCount === 0) {
        throw conflict('Send Pre Purchase Orders to the vendors before creating purchase orders');
      }

      const requests = await tx.segregationRequest.findMany({ where: { salesOrderId: id, status: { in: ['ACCEPTED', 'PARTIAL'] } } });
      const hasUnacknowledgedAllocation = allocations.some((allocation) => !requests.some((request) =>
        request.lineId === allocation.lineId &&
        request.vendorId === allocation.vendorId &&
        request.acceptedQty === allocation.qty,
      ));
      if (hasUnacknowledgedAllocation) {
        throw conflict('Every assigned quantity needs a vendor reply');
      }

      return createPurchaseOrders(tx, id, req.user!.id);
    });
    res.json({ ok: true, purchaseOrders: created });
  }),
);

purchaseOrdersRouter.delete(
  '/:id',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const order = await prisma.purchaseOrder.findUnique({ where: { id } });
    if (!order) {
      throw notFound('Sales order not found');
    }
    // goods have physically moved once a vendor dispatches, so the order and its receipts must stay on record
    const dispatchCount = await prisma.dispatch.count({ where: { vendorPo: { salesOrderId: id } } });
    if (dispatchCount) {
      throw conflict('Vendors have already dispatched against this sales order, so it can no longer be deleted');
    }
    await prisma.$transaction(async (tx) => {
      await releaseWarehouseForOrder(tx, id);
      await tx.purchaseOrder.delete({ where: { id } });
    });
    res.json({ ok: true });
  }),
);
