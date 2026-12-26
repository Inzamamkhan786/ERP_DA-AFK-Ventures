/**
 * Centralised Direct Fulfilment:
 * AFK uploads the order file, the system gives each SKU to a vendor, and the vendor accepts it, which goes straight
 * to the AFK warehouse. The warehouse accepts it, then the vendor uploads the seal, which creates the challan.
 * Until then the DfChallan row is only the vendor's shipment, and its number is not shown.
 */
import { Router, raw } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { round2 } from '../../shared/df-documents.js';
import { allocate, offerFromLink, rankOffers } from '../../shared/allocation.js';
import { initials, parseManifest } from './self-shipped.routes.js';

export const centralRouter = Router();

centralRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS', 'WAREHOUSE', 'VENDOR'));

const UPLOADERS = ['ADMIN', 'PURCHASE'] as const;
const RECEIVERS = ['ADMIN', 'WAREHOUSE'] as const;
const WAREHOUSE_ONLY = ['WAREHOUSE'] as const;

const vendorName = (vendor: { name: string; warehouseName: string | null }) => vendor.warehouseName || vendor.name;
const skuKey = (value: string) => value.toUpperCase().replace(/[\s_]+/g, '-');
const dateOnly = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

async function ownVendorId(req: Request) {
  const me = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { vendorId: true } });
  if (!me?.vendorId) throw forbidden('This account is not linked to a vendor');
  return me.vendorId;
}

const productSelect = {
  id: true,
  sku: true,
  asin: true,
  brand: true,
  afkRate: true,
  vendors: {
    where: { vendor: { isActive: true } },
    include: { vendor: { select: { id: true, name: true, warehouseName: true, tatDays: true } } },
  },
} as const;

type CentralProduct = Prisma.ProductGetPayload<{ select: typeof productSelect }>;

/** The same ranking as purchase orders: highest profit, then shortest TAT, then largest inventory. */
function chooseVendor(product: CentralProduct | undefined, qty: number, declined: string[]) {
  if (!product) return { vendorId: null, rate: null, status: 'UNASSIGNED', note: 'This SKU or ASIN is not in Items.' };
  const offers = product.vendors.filter((link) => !declined.includes(link.vendorId)).map(offerFromLink);
  const afkRate = product.afkRate === null ? null : Number(product.afkRate);
  const picked = allocate(qty, offers, afkRate);
  const winner = picked.allocations[0];
  if (winner) return { vendorId: winner.vendorId, rate: winner.whRate, status: 'PENDING', note: null };
  const note = picked.manual
    ? 'Two vendors have the same profit, TAT and inventory. Choose one.'
    : afkRate === null
      ? 'This item has no AFK TP.'
      : declined.length
        ? 'No other vendor can supply this at a profit.'
        : 'No vendor price gives a profit.';
  return { vendorId: null, rate: null, status: 'UNASSIGNED', note };
}

async function productsById(ids: string[]) {
  const products = await prisma.product.findMany({ where: { id: { in: ids } }, select: productSelect });
  return new Map(products.map((product) => [product.id, product]));
}

/** Links order rows to Items by SKU, then by ASIN. */
async function productMatcher() {
  const products = await prisma.product.findMany({ select: productSelect });
  const bySku = new Map(products.map((product) => [skuKey(product.sku), product]));
  const byAsin = new Map<string, CentralProduct>();
  for (const product of products) {
    const asin = product.asin?.toUpperCase();
    if (asin && !byAsin.has(asin)) byAsin.set(asin, product);
  }
  return (sku: string, asin: string | null) => (sku ? bySku.get(skuKey(sku)) : undefined) ?? (asin ? byAsin.get(asin.toUpperCase()) : undefined);
}

centralRouter.post(
  '/uploads',
  requireRole(...UPLOADERS),
  raw({ type: '*/*', limit: '20mb' }),
  asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('No file received');
    const fileName = String(req.query.filename ?? 'orders.xlsx').slice(0, 200);
    const parsed = await parseManifest(req.body, fileName);
    const match = await productMatcher();

    const occurrences = new Map<string, number>();
    const rows = parsed.rows.map((row) => {
      const base = [row.orderId, row.asin, row.sku, row.trackingId, row.qty].join('|');
      const occurrence = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, occurrence);
      const product = match(row.sku, row.asin);
      return {
        rowNumber: row.rowNumber,
        orderDate: row.orderDate,
        orderId: row.orderId,
        asin: row.asin || product?.asin || null,
        sku: product?.sku || row.sku || row.masterSku || row.asin,
        qty: row.qty,
        trackingId: row.trackingId || null,
        productId: product?.id ?? null,
        sourceKey: `${base}|${occurrence}`,
      };
    });
    const known = new Set((await prisma.dfCentralLine.findMany({
      where: { sourceKey: { in: rows.map((row) => row.sourceKey) } },
      select: { sourceKey: true },
    })).map((line) => line.sourceKey));
    const lines = rows.filter((row) => !known.has(row.sourceKey));
    const duplicates = rows.length - lines.length;
    if (!lines.length) {
      throw badRequest(duplicates ? 'No new orders were added. Every row in this file was already uploaded.' : 'No order rows were found in this file.');
    }

    const bySku = new Map<string, { productId: string | null; sku: string; asin: string | null; qty: number }>();
    for (const line of lines) {
      const current = bySku.get(line.sku);
      if (current) current.qty += line.qty;
      else bySku.set(line.sku, { productId: line.productId, sku: line.sku, asin: line.asin, qty: line.qty });
    }
    const products = await productsById([...bySku.values()].flatMap((item) => (item.productId ? [item.productId] : [])));
    const assignments = [...bySku.values()].map((item) => ({
      ...item,
      ...chooseVendor(item.productId ? products.get(item.productId) : undefined, item.qty, []),
    }));

    const upload = await prisma.dfCentralUpload.create({
      data: {
        fileName,
        sheetName: parsed.sheetName,
        createdById: req.user!.id,
        lines: { create: lines },
        assignments: { create: assignments },
      },
    });
    const unassigned = assignments.filter((item) => item.status === 'UNASSIGNED').reduce((sum, item) => sum + item.qty, 0);
    res.status(201).json({
      id: upload.id,
      orders: lines.length,
      pieces: lines.reduce((sum, line) => sum + line.qty, 0),
      unassigned,
      duplicates,
      skipped: parsed.skipped,
    });
  }),
);

const challanSelect = {
  id: true,
  number: true,
  challanDate: true,
  status: true,
  receivedAt: true,
  shippedAt: true,
  sealFileName: true,
  signatureFileName: true,
  invoiceTraceNumber: true,
  uploadedInvoiceFileName: true,
  vendor: { select: { id: true, name: true, warehouseName: true } },
  lines: { select: { id: true, masterSku: true, asin: true, qty: true, receivedQty: true }, orderBy: { masterSku: 'asc' } },
} as const;

/** A challan exists only after the warehouse has accepted it and the vendor has put the seal on it. */
const challanNumberOf = (challan: { number: string; status: string; receivedAt: Date | null }) =>
  (challan.receivedAt && challan.status === 'CONFIRMED' ? challan.number : null);

/** What happens to a shipment after the vendor accepts. No prices, so the warehouse can see it. */
function challanView(challan: Prisma.DfChallanGetPayload<{ select: typeof challanSelect }>) {
  return {
    id: challan.id,
    number: challanNumberOf(challan),
    challanDate: dateOnly(challan.challanDate),
    stage: challan.shippedAt ? 'SHIPPED' : challan.receivedAt ? 'RECEIVED' : 'AWAITING',
    needsSeal: challan.receivedAt !== null && challan.status === 'AWAITING_SEAL',
    sealFileName: challan.sealFileName,
    signatureFileName: challan.signatureFileName,
    invoiceTraceNumber: challan.invoiceTraceNumber,
    uploadedInvoiceFileName: challan.uploadedInvoiceFileName,
    vendor: { id: challan.vendor.id, name: vendorName(challan.vendor) },
    pieces: challan.lines.reduce((sum, line) => sum + line.qty, 0),
    short: challan.receivedAt ? challan.lines.reduce((sum, line) => sum + line.qty - (line.receivedQty ?? 0), 0) : 0,
    lines: challan.lines.map((line) => ({ id: line.id, sku: line.masterSku, asin: line.asin, qty: line.qty, receivedQty: line.receivedQty })),
  };
}

/** AFK sees every assignment. A vendor sees only its own, and never the customer orders. */
centralRouter.get(
  '/uploads',
  requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS', 'VENDOR'),
  asyncHandler(async (req, res) => {
    const vendorId = req.user!.role === 'VENDOR' ? await ownVendorId(req) : null;
    const uploads = await prisma.dfCentralUpload.findMany({
      where: vendorId ? { assignments: { some: { vendorId } } } : {},
      orderBy: { createdAt: 'desc' },
      include: {
        lines: { select: { qty: true } },
        assignments: {
          where: vendorId ? { vendorId } : {},
          orderBy: [{ sku: 'asc' }, { createdAt: 'asc' }],
          include: { vendor: { select: { name: true, warehouseName: true } }, challan: { select: challanSelect } },
        },
      },
    });
    const products = vendorId
      ? new Map<string, CentralProduct>()
      : await productsById(uploads.flatMap((upload) => upload.assignments.flatMap((item) => (item.status === 'UNASSIGNED' && item.productId ? [item.productId] : []))));

    res.json({
      uploads: uploads.map((upload) => {
        const challans = new Map<string, ReturnType<typeof challanView>>();
        for (const item of upload.assignments) {
          if (item.challan && !challans.has(item.challan.id)) challans.set(item.challan.id, challanView(item.challan));
        }
        return {
          id: upload.id,
          fileName: upload.fileName,
          createdAt: upload.createdAt,
          orders: vendorId ? null : upload.lines.length,
          pieces: vendorId
            // pieces being sent again were already counted once
            ? upload.assignments.reduce((sum, item) => sum + (item.note?.startsWith(RESEND_NOTE) ? 0 : item.qty), 0)
            : upload.lines.reduce((sum, line) => sum + line.qty, 0),
          assignments: upload.assignments.map((item) => ({
            id: item.id,
            sku: item.sku,
            asin: item.asin,
            qty: item.qty,
            rate: item.rate === null ? null : Number(item.rate),
            status: item.status,
            note: item.note,
            resend: item.note?.startsWith(RESEND_NOTE) ?? false,
            vendor: item.vendor ? vendorName(item.vendor) : null,
            challanNumber: item.challan ? challanNumberOf(item.challan) : null,
            options: item.status === 'UNASSIGNED' && item.productId && products.get(item.productId)
              ? rankOffers(products.get(item.productId)!.vendors.filter((link) => link.whRate !== null && !item.declinedVendorIds.includes(link.vendorId)).map(offerFromLink))
                .map((offer) => ({
                  vendorId: offer.vendorId,
                  name: vendorName(products.get(item.productId!)!.vendors.find((link) => link.vendorId === offer.vendorId)!.vendor),
                  rate: offer.whRate,
                  inventory: offer.inventory,
                  tatDays: offer.tatDays,
                }))
              : [],
          })),
          challans: [...challans.values()],
        };
      }),
    });
  }),
);

const assignSchema = z.object({ vendorId: z.string().uuid('Choose a vendor') });

/** AFK picks the vendor for units the system could not place. */
centralRouter.post(
  '/assignments/:id/assign',
  requireRole(...UPLOADERS),
  validate(assignSchema),
  asyncHandler(async (req, res) => {
    const { vendorId } = req.body as z.infer<typeof assignSchema>;
    const item = await prisma.dfCentralAssignment.findUnique({ where: { id: String(req.params.id) } });
    if (!item) throw notFound('Item not found');
    if (item.status !== 'UNASSIGNED' || !item.productId) throw badRequest('These units cannot be assigned. Refresh and try again.');
    const link = await prisma.productVendor.findUnique({ where: { productId_vendorId: { productId: item.productId, vendorId } } });
    if (!link || link.whRate === null) throw badRequest('This vendor has no Wh TP for this item.');
    await prisma.dfCentralAssignment.update({
      where: { id: item.id },
      data: { vendorId, rate: link.whRate, status: 'PENDING', note: null },
    });
    res.json({ ok: true });
  }),
);

/** Runs the matching and ranking again for unassigned units, after Items or prices are corrected. */
centralRouter.post(
  '/uploads/:id/assign-again',
  requireRole(...UPLOADERS),
  asyncHandler(async (req, res) => {
    const items = await prisma.dfCentralAssignment.findMany({ where: { uploadId: String(req.params.id), status: 'UNASSIGNED' } });
    const match = await productMatcher();
    let assigned = 0;
    for (const item of items) {
      const product = match(item.sku, item.asin);
      const choice = chooseVendor(product, item.qty, item.declinedVendorIds);
      await prisma.dfCentralAssignment.updateMany({
        where: { id: item.id, status: 'UNASSIGNED' },
        data: { ...choice, productId: product?.id ?? null },
      });
      if (choice.status === 'PENDING') assigned += item.qty;
    }
    res.json({ assigned });
  }),
);

const respondSchema = z.object({
  items: z.array(z.object({ id: z.string().uuid(), qty: z.number().int().min(0) })).min(1, 'Nothing to accept'),
});

/** One shipment for everything the vendor has accepted on this upload. It goes to the warehouse to be verified. */
async function createChallan(tx: Prisma.TransactionClient, uploadId: string, vendorId: string, userId: string) {
  const accepted = await tx.dfCentralAssignment.findMany({ where: { uploadId, vendorId, status: 'ACCEPTED', challanId: null } });
  if (!accepted.length) return null;
  const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: vendorId } });
  const product = await tx.product.findFirst({
    where: { id: { in: accepted.flatMap((item) => (item.productId ? [item.productId] : [])) }, brand: { not: null } },
    select: { brand: true },
  });
  const lines = new Map<string, { productId: string | null; masterSku: string; asin: string | null; qty: number; rate: number }>();
  for (const item of accepted) {
    const key = `${item.sku}|${Number(item.rate)}`;
    const line = lines.get(key);
    if (line) line.qty += item.qty;
    else lines.set(key, { productId: item.productId, masterSku: item.sku, asin: item.asin, qty: item.qty, rate: Number(item.rate) });
  }

  const prefix = initials(vendorName(vendor));
  let suffix = (await tx.dfChallan.count({ where: { vendorId } })) + 1;
  while (await tx.dfChallan.findUnique({ where: { vendorId_number: { vendorId, number: `${prefix}${suffix}` } }, select: { id: true } })) suffix += 1;
  const challan = await tx.dfChallan.create({
    data: {
      number: `${prefix}${suffix}`,
      vendorId,
      challanDate: new Date(`${todayIst()}T00:00:00.000Z`),
      brand: product?.brand || null,
      status: 'AWAITING_RECEIPT',
      model: 'CENTRALISED',
      createdById: userId,
      lines: { create: [...lines.values()].map((line) => ({ ...line, amount: round2(line.qty * line.rate) })) },
    },
  });
  await tx.dfCentralAssignment.updateMany({ where: { id: { in: accepted.map((item) => item.id) } }, data: { challanId: challan.id } });
  return challan;
}

/** Marks an assignment that asks a vendor to send short pieces again. */
export const RESEND_NOTE = 'Send again';

/** Pieces the warehouse did not accept go back to the same vendor, to be accepted and sent on a new challan. */
export async function resendShort(tx: Prisma.TransactionClient, challanId: string) {
  const challan = await tx.dfChallan.findUniqueOrThrow({ where: { id: challanId }, include: { lines: true, centralAssignments: true } });
  let pieces = 0;
  for (const line of challan.lines) {
    const short = line.qty - (line.receivedQty ?? line.qty);
    if (short <= 0) continue;
    const same = challan.centralAssignments.filter((item) => item.sku === line.masterSku);
    const source = same.find((item) => Number(item.rate) === Number(line.rate)) ?? same[0];
    if (!source) continue;
    await tx.dfCentralAssignment.create({
      data: {
        uploadId: source.uploadId,
        vendorId: challan.vendorId,
        productId: source.productId,
        sku: source.sku,
        asin: source.asin,
        qty: short,
        rate: line.rate,
        status: 'PENDING',
        note: `${RESEND_NOTE}: short on challan ${challanNumberOf(challan) ?? 'the last delivery'}`,
        declinedVendorIds: source.declinedVendorIds,
      },
    });
    pieces += short;
  }
  return pieces;
}

/** The vendor accepts all, part or none of each SKU. What is not accepted goes to the next best vendor. */
centralRouter.post(
  '/uploads/:id/respond',
  requireRole('VENDOR'),
  validate(respondSchema),
  asyncHandler(async (req, res) => {
    const vendorId = await ownVendorId(req);
    const body = req.body as z.infer<typeof respondSchema>;
    const items = await prisma.dfCentralAssignment.findMany({
      where: { id: { in: body.items.map((item) => item.id) }, uploadId: String(req.params.id), vendorId, status: 'PENDING' },
    });
    if (items.length !== body.items.length) throw badRequest('Some items have changed. Refresh and try again.');
    const answers = new Map(body.items.map((item) => [item.id, item.qty]));
    for (const item of items) {
      if (answers.get(item.id)! > item.qty) throw badRequest(`You can accept at most ${item.qty} of ${item.sku}.`);
    }
    const products = await productsById(items.flatMap((item) => (item.productId ? [item.productId] : [])));

    let accepted = 0;
    let passedOn = 0;
    await prisma.$transaction(async (tx) => {
      for (const item of items) {
        const qty = answers.get(item.id)!;
        const left = item.qty - qty;
        const declined = [...item.declinedVendorIds, vendorId];
        const next = left > 0 ? chooseVendor(item.productId ? products.get(item.productId) : undefined, left, declined) : null;
        const changed = await tx.dfCentralAssignment.updateMany({
          where: { id: item.id, vendorId, status: 'PENDING' },
          data: qty > 0 ? { qty, status: 'ACCEPTED' } : { ...next!, declinedVendorIds: declined },
        });
        if (changed.count !== 1) throw badRequest('Some items have changed. Refresh and try again.');
        if (qty > 0 && next) {
          await tx.dfCentralAssignment.create({
            data: {
              uploadId: item.uploadId,
              productId: item.productId,
              sku: item.sku,
              asin: item.asin,
              qty: left,
              declinedVendorIds: declined,
              ...next,
            },
          });
        }
        accepted += qty;
        passedOn += left;
      }
      await createChallan(tx, String(req.params.id), vendorId, req.user!.id);
    });
    res.json({ accepted, passedOn });
  }),
);

/** Count for the sidebar: challans on the way to the warehouse. */
centralRouter.get(
  '/pending',
  requireRole(...RECEIVERS),
  asyncHandler(async (_req, res) => {
    res.json({ count: await prisma.dfChallan.count({ where: { model: 'CENTRALISED', status: 'AWAITING_RECEIPT' } }) });
  }),
);

/** Centralised challans for the warehouse, with the customer orders to label. */
centralRouter.get(
  '/receiving',
  requireRole(...RECEIVERS),
  asyncHandler(async (_req, res) => {
    const challans = await prisma.dfChallan.findMany({
      where: { model: 'CENTRALISED' },
      orderBy: [{ challanDate: 'desc' }, { seq: 'desc' }],
      select: { ...challanSelect, seq: true, centralAssignments: { select: { uploadId: true, sku: true, qty: true } } },
    });
    const uploadIds = [...new Set(challans.flatMap((challan) => challan.centralAssignments.map((item) => item.uploadId)))];
    const orders = await prisma.dfCentralLine.findMany({
      where: { uploadId: { in: uploadIds } },
      orderBy: [{ sku: 'asc' }, { orderId: 'asc' }],
      select: { id: true, uploadId: true, sku: true, orderId: true, qty: true, trackingId: true },
    });

    // When a SKU is shared between vendors, each order goes to one challan only: the older challan takes the first orders.
    const queues = new Map<string, { order: (typeof orders)[number]; left: number }[]>();
    for (const order of orders) {
      const key = `${order.uploadId}|${order.sku}`;
      queues.set(key, [...(queues.get(key) ?? []), { order, left: order.qty }]);
    }
    const labels = new Map<string, { id: string; orderId: string; sku: string; qty: number; trackingId: string | null }[]>();
    // Accepted challans keep their orders, in the order they were accepted, and take only the accepted pieces.
    // Short pieces are then left for the delivery that sends them again.
    const byTurn = [...challans].sort((a, b) =>
      (a.receivedAt?.getTime() ?? Infinity) - (b.receivedAt?.getTime() ?? Infinity) || a.seq - b.seq);
    for (const challan of byTurn) {
      const list: NonNullable<ReturnType<typeof labels.get>> = [];
      const accepted = new Map<string, number>();
      for (const line of challan.lines) accepted.set(line.masterSku, (accepted.get(line.masterSku) ?? 0) + (line.receivedQty ?? 0));
      for (const item of challan.centralAssignments) {
        let need = item.qty;
        if (challan.receivedAt) {
          need = Math.min(item.qty, accepted.get(item.sku) ?? 0);
          accepted.set(item.sku, (accepted.get(item.sku) ?? 0) - need);
        }
        for (const entry of queues.get(`${item.uploadId}|${item.sku}`) ?? []) {
          const take = Math.min(need, entry.left);
          if (take <= 0) continue;
          need -= take;
          entry.left -= take;
          const { id, orderId, sku, trackingId } = entry.order;
          list.push({ id, orderId, sku, qty: take, trackingId });
        }
      }
      labels.set(challan.id, list);
    }
    res.json({ challans: challans.map((challan) => ({ ...challanView(challan), orders: labels.get(challan.id) ?? [] })) });
  }),
);

const receiveSchema = z.object({
  lines: z.array(z.object({ id: z.string().uuid(), receivedQty: z.number().int().min(0) })).min(1),
});

centralRouter.post(
  '/challans/:id/receive',
  requireRole(...WAREHOUSE_ONLY),
  validate(receiveSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof receiveSchema>;
    const challan = await prisma.dfChallan.findFirst({ where: { id: String(req.params.id), model: 'CENTRALISED' }, include: { lines: true } });
    if (!challan) throw notFound('Challan not found');
    const counts = new Map(body.lines.map((line) => [line.id, line.receivedQty]));
    for (const line of challan.lines) {
      const received = counts.get(line.id);
      if (received === undefined) throw badRequest(`Enter the received quantity for ${line.masterSku}.`);
      if (received > line.qty) throw badRequest(`${line.masterSku} cannot be more than the ${line.qty} the vendor entered.`);
    }
    const total = challan.lines.reduce((sum, line) => sum + counts.get(line.id)!, 0);
    const sealed = Boolean(challan.sealStoredName || challan.signatureStoredName);
    const status = total === 0 ? 'NOT_RECEIVED' : sealed ? 'CONFIRMED' : 'AWAITING_SEAL';
    await prisma.$transaction(async (tx) => {
      const changed = await tx.dfChallan.updateMany({
        where: { id: challan.id, status: 'AWAITING_RECEIPT' },
        data: { receivedAt: new Date(), receivedById: req.user!.id, status, challanDate: new Date(`${todayIst()}T00:00:00.000Z`) },
      });
      if (changed.count !== 1) throw badRequest('This is already accepted. Refresh and try again.');
      for (const line of challan.lines) {
        await tx.dfChallanLine.update({ where: { id: line.id }, data: { receivedQty: counts.get(line.id)! } });
      }
      await resendShort(tx, challan.id);
    });
    res.json({ ok: true, number: status === 'CONFIRMED' ? challan.number : null, needsSeal: status === 'AWAITING_SEAL', short: challan.lines.reduce((sum, line) => sum + line.qty, 0) - total });
  }),
);

centralRouter.post(
  '/challans/:id/ship',
  requireRole(...RECEIVERS),
  asyncHandler(async (req, res) => {
    const changed = await prisma.dfChallan.updateMany({
      // Shipping does not wait for the vendor's seal.
      where: { id: String(req.params.id), model: 'CENTRALISED', status: { in: ['AWAITING_SEAL', 'CONFIRMED'] }, receivedAt: { not: null }, shippedAt: null },
      data: { shippedAt: new Date() },
    });
    if (changed.count !== 1) throw badRequest('Accept the quantity before marking the goods shipped.');
    res.json({ ok: true });
  }),
);
