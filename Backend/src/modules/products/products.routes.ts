import express, { Router } from 'express';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { badRequest, conflict, HttpError, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { attributes, type Attributes, defaultMarketplace, groupSkuRows, masterSkuOf, MAX_VENDORS, missingAmazonAsin, parseSkuSheet } from './sku-sheet.js';
import { pick } from '../../shared/sheet.js';
import { Prisma } from '../../generated/prisma/client.js';
import { outstandingOf, progressOf } from '../../shared/fulfilment.js';

/** Normalise warehouse labels so "Glow World" ≈ "Glowworld" and "Click&Kart" ≈ "Click and kart". */
function vendorKey(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '');
}

export const productsRouter = Router();

export { masterSkuOf };

const PAGE_SIZE = 100;
/** Page size of the main Items list (all items, newest upload first). */
const ALL_ITEMS_PAGE_SIZE = 50;

/** Every product response carries its vendor offers in position order. */
const withVendors = {
  vendors: { orderBy: { position: 'asc' as const }, include: { vendor: { select: { id: true, name: true, isActive: true } } } },
  _count: { select: { orderLines: true, allocations: true } },
};

const money = z.coerce.number().min(0).nullish().transform((v) => v ?? null);
const attribute = z.string().trim().nullable().transform((s) => s || null).optional();

function productSearch(q: string): Prisma.ProductWhereInput {
  if (!q) return {};
  const keys = ['sku', 'name', 'asin', 'masterSku', 'styleId', ...attributes];
  return { OR: keys.map((key) => ({ [key]: { contains: q, mode: 'insensitive' } })) };
}

/** Amazon is the default marketplace; create or re-enable it so Amazon-only imports do not stall. */
async function ensureAmazonMarketplace() {
  const existing = await prisma.marketplace.findFirst({ where: { name: { equals: 'Amazon', mode: 'insensitive' } } });
  if (existing) {
    if (!existing.isActive) {
      await prisma.marketplace.update({ where: { id: existing.id }, data: { isActive: true } });
    }
    return existing.name;
  }
  return (await prisma.marketplace.create({ data: { name: 'Amazon' } })).name;
}

type AttributeKey = (typeof attributes)[number];
type AttributeRow = { id: string; name: string; isActive: boolean };

/** Create or re-enable a Master data option so bulk imports are not blocked by missing categories/brands/etc. */
async function ensureAttribute(key: AttributeKey, name: string, cache: Map<string, AttributeRow>) {
  const existing = cache.get(name.toLowerCase());
  if (existing?.isActive) return existing.name;
  if (existing && !existing.isActive) {
    const updated = await (prisma[key] as { update(args: object): Promise<AttributeRow> }).update({
      where: { id: existing.id },
      data: { isActive: true },
    });
    cache.set(updated.name.toLowerCase(), updated);
    return updated.name;
  }
  const created = await (prisma[key] as { create(args: object): Promise<AttributeRow> }).create({
    data: { name: name.trim() },
  });
  cache.set(created.name.toLowerCase(), created);
  return created.name;
}

// Match spreadsheet values without regard to case; missing options are created in Master data on import/save.
async function attributeResolver() {
  await ensureAmazonMarketplace();
  const lists = await Promise.all(attributes.map(async (key) => {
    const source: { findMany(): Promise<AttributeRow[]> } = prisma[key];
    const rows = await source.findMany();
    return [key, new Map(rows.map((row) => [row.name.toLowerCase(), row]))] as const;
  }));
  return async (fields: Attributes, previous?: Attributes) => {
    for (const [key, options] of lists) {
      let value = fields[key];
      if (key === 'marketplace') {
        value = defaultMarketplace(value);
        fields.marketplace = value;
      }
      if (!value || value === previous?.[key]) continue;
      fields[key] = await ensureAttribute(key, value, options);
    }
  };
}

const itemSchema = z.object({
  sku: z.string().trim().min(1, 'Item SKU is required'),
  name: z.string().trim().min(1),
  asin: attribute,
  marketplace: attribute,
  styleId: z.string().trim().nullish().transform((v) => v || null),
  category: attribute,
  brand: attribute,
  fabric: attribute,
  colour: attribute,
  size: attribute,
  mrp: money,
  afkRate: money,
  /** Free stock at DA AFK main warehouse (also increased automatically on GRN). */
  warehouseQty: z.coerce.number().int().min(0).optional(),
  vendors: z
    .array(z.object({ vendorId: z.string().trim().min(1), whRate: z.coerce.number().min(0), inventory: z.coerce.number().int().min(0).optional() }))
    .min(1, 'Add at least one vendor')
    .max(5, 'A SKU can have up to 5 vendors')
    .refine((v) => new Set(v.map((x) => x.vendorId)).size === v.length, 'Each vendor can be added only once'),
});

type VendorInput = z.infer<typeof itemSchema>['vendors'];

async function validateItemAsin(
  asin: string | null | undefined,
  marketplace: string | null | undefined,
  links: { vendorId: string }[],
) {
  const vendors = !asin?.trim() && !marketplace ? await prisma.vendor.findMany({
    where: { id: { in: links.map((link) => link.vendorId) } },
    select: { marketplace: { select: { name: true } } },
  }) : [];
  if (missingAmazonAsin(asin, marketplace, vendors.map((v) => v.marketplace?.name))) {
    throw badRequest('ASIN is required for Amazon items.');
  }
}

const linkRows = (vendors: VendorInput) =>
  vendors.map((v, i) => ({ vendorId: v.vendorId, whRate: v.whRate, inventory: v.inventory ?? 0, stockReportedAt: v.inventory === undefined ? null : new Date(), position: i + 1 }));

/** Keep reported stock when an item master edit changes prices or vendor order. */
async function syncVendorLinks(tx: Prisma.TransactionClient, productId: string, vendors: VendorInput) {
  const existing = await tx.productVendor.findMany({ where: { productId } });
  const wanted = new Set(vendors.map((v) => v.vendorId));
  const removed = existing.filter((v) => !wanted.has(v.vendorId));
  if (removed.length && await tx.purchaseOrderAllocation.count({ where: { productId, vendorId: { in: removed.map((v) => v.vendorId) } } })) {
    throw conflict('A vendor with PO allocations cannot be removed from this SKU');
  }
  if (removed.length) await tx.productVendor.deleteMany({ where: { id: { in: removed.map((v) => v.id) } } });
  for (const link of existing.filter((v) => wanted.has(v.vendorId))) {
    await tx.productVendor.update({ where: { id: link.id }, data: { position: link.position + 100 } });
  }
  for (const [index, vendor] of vendors.entries()) {
    const old = existing.find((v) => v.vendorId === vendor.vendorId);
    const stock = vendor.inventory === undefined ? {} : { inventory: vendor.inventory, stockReportedAt: new Date() };
    if (old) {
      await tx.productVendor.update({ where: { id: old.id }, data: { position: index + 1, whRate: vendor.whRate, ...stock } });
    } else {
      await tx.productVendor.create({ data: { productId, vendorId: vendor.vendorId, position: index + 1, whRate: vendor.whRate, inventory: vendor.inventory ?? 0, stockReportedAt: vendor.inventory === undefined ? null : new Date() } });
    }
  }
}

productsRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS'));

productsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = String(req.query.q ?? '').trim();
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const where = productSearch(q);
    const [total, products] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        // most recently uploaded first (manual adds count as uploads too), then by SKU
        orderBy: [{ upload: { createdAt: 'desc' } }, { sku: 'asc' }],
        skip: (page - 1) * ALL_ITEMS_PAGE_SIZE,
        take: ALL_ITEMS_PAGE_SIZE,
        include: withVendors,
      }),
    ]);
    res.json({ total, page, pageSize: ALL_ITEMS_PAGE_SIZE, products });
  }),
);

productsRouter.post(
  '/',
  requireRole('ADMIN', 'PURCHASE'),
  validate(itemSchema),
  asyncHandler(async (req, res) => {
    if (await prisma.product.findUnique({ where: { sku: req.body.sku } })) throw conflict('This item SKU already exists');
    const { vendors, ...fields } = req.body as z.infer<typeof itemSchema>;
    fields.marketplace = defaultMarketplace(fields.marketplace);
    const resolve = await attributeResolver();
    await resolve(fields);
    await validateItemAsin(fields.asin, fields.marketplace, vendors);
    const product = await prisma.$transaction(async (tx) => {
      const upload = await tx.itemUpload.create({
        data: { fileName: 'Manual entry', isManual: true, created: 1, createdById: req.user!.id },
      });
      return tx.product.create({
        data: { ...fields, masterSku: masterSkuOf(fields.sku), uploadId: upload.id, vendors: { create: linkRows(vendors) } },
        include: withVendors,
      });
    });
    res.status(201).json({ product });
  }),
);

/** Sample sheet in the exact format the bulk import reads. */
productsRouter.get(
  '/sample',
  asyncHandler(async (_req, res) => {
    // the dummy row uses real vendors when there are some, so the untouched sample imports cleanly
    const real = await prisma.vendor.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, take: 3, select: { name: true, warehouseName: true } });
    // Prefer warehouse name in the sample when set (e.g. Krishnam), else the vendor/person name (e.g. Mudit)
    const dummyVendors = [0, 1, 2].map((i) => real[i]?.warehouseName?.trim() || real[i]?.name || `Vendor ${'ABC'[i]}`);
    const dummyTp = [213, 211, 198];

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('SKUs');
    ws.columns = [
      { header: 'Item SKU', key: 'sku', width: 24 },
      { header: 'Item Name', key: 'name', width: 48 },
      { header: 'ASIN', key: 'asin', width: 16 },
      { header: 'MRP', key: 'mrp', width: 10 },
      { header: 'AFK TP (without GST)', key: 'afk', width: 22 },
      { header: 'Style ID', key: 'styleId', width: 16 },
      ...attributes.map((key) => ({ header: key[0]!.toUpperCase() + key.slice(1), key, width: 18 })),
      ...Array.from({ length: MAX_VENDORS }, (_, i) => [
        { header: `Vendor ${i + 1}`, key: `v${i + 1}`, width: 20 },
        { header: `TP ${i + 1}`, key: `tp${i + 1}`, width: 10 },
      ]).flat(),
    ];
    ws.getRow(1).font = { bold: true };
    ws.getColumn('sku').numFmt = '@';
    ws.getColumn('asin').numFmt = '@';
    ws.getCell('C1').note = 'Required for Amazon items only. Leave blank to keep the saved ASIN.';
    const example: Record<string, string | number> = {
      sku: '2Tone-Kurtis-L',
      name: 'Sample Two Tone Cotton Kurti For Women ( L )',
      asin: 'B0SAMPLE01',
      marketplace: 'Amazon',
      mrp: 1299,
      afk: 235,
    };
    dummyVendors.forEach((name, i) => {
      example[`v${i + 1}`] = name;
      example[`tp${i + 1}`] = dummyTp[i]!;
    });
    ws.addRow(example);

    const help = wb.addWorksheet('Instructions');
    help.getColumn(1).width = 120;
    [
      'Fill the "SKUs" sheet, one row per SKU. Keep the header row as it is and replace the dummy row with your own.',
      'Valid rows are saved. Review skipped row numbers and reasons after import, then correct those rows and upload them again.',
      'Item SKU is required. Master SKU is worked out automatically (last "-part" removed, e.g. 2Tone-Kurtis-L becomes 2Tone-Kurtis).',
      'Marketplace defaults to Amazon when blank. Labels such as "Amazon Vendor" are also treated as Amazon. Other names must exist in Master data.',
      'ASIN is required for Amazon items (the default). A blank ASIN keeps the saved value on updates.',
      'A blank ASIN keeps the saved value. For repeated rows, enter the ASIN once per SKU.',
      'To update identifiers only, upload Item SKU, Marketplace and ASIN. Omitted columns keep their saved values.',
      'A SKU can have up to 5 vendors: Vendor 1 with TP 1 (its Wh TP without GST), Vendor 2 with TP 2, and so on. Leave unused groups empty.',
      'Vendor columns match the warehouse name (e.g. Krishnam, Glowworld). Spelling differences like Glow World / Glowworld and Click&Kart / Click and kart are treated as the same.',
      'If a warehouse in the sheet is not in Vendors yet, it is created automatically (name = warehouse). Add phone/login later under Vendors if needed.',
      'Vendors report their available inventory after they receive an account. The item master does not set their stock.',
      'Style ID and item attributes are optional. New category, brand, fabric, colour and size names are added to Master data automatically. Blank attribute cells keep existing values.',
      'Orders go to the lowest positive Wh TP below AFK TP. If none qualifies, the line stays unassigned for review.',
      'Matched warehouse rates are always saved. Columns with a blank TP are listed as missing rates; they do not block other vendors on the same SKU.',
      'The same Item SKU may appear on multiple rows with different vendors. The import combines them into one SKU with up to 5 vendors and preserves any inventory already reported.',
      'Profit and Profit % are calculated for you, so they are not part of the sheet.',
    ].forEach((line) => help.addRow([line]));

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="sku-sample-sheet.xlsx"');
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }),
);

productsRouter.get(
  '/uploads',
  asyncHandler(async (_req, res) => {
    const uploads = await prisma.itemUpload.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { createdBy: { select: { name: true } }, _count: { select: { items: true } } },
    });
    res.json({ uploads });
  }),
);

productsRouter.get(
  '/uploads/:id',
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const q = String(req.query.q ?? '').trim();
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const upload = await prisma.itemUpload.findUnique({ where: { id }, include: { createdBy: { select: { name: true } } } });
    if (!upload) throw notFound('Upload not found');
    const where = { uploadId: id, ...productSearch(q) };
    const [total, products] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({ where, orderBy: { sku: 'asc' }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: withVendors }),
    ]);
    res.json({ upload, total, page, pageSize: PAGE_SIZE, products });
  }),
);

const MASTER_PAGE_SIZE = 50;

function masterKey(product: { sku: string; masterSku: string | null }) {
  return product.masterSku || masterSkuOf(product.sku);
}

/** A sales-order line belongs to a Master SKU through its item, or through the SKU when the line was never linked. */
function masterLookup(products: { id: string; sku: string; masterSku: string | null }[]) {
  const byId = new Map(products.map((product) => [product.id, masterKey(product)]));
  const bySku = new Map(products.map((product) => [product.sku.toLowerCase(), masterKey(product)]));
  return (productId: string | null | undefined, sku: string) =>
    (productId ? byId.get(productId) : undefined) ?? bySku.get(sku.toLowerCase()) ?? null;
}

type OrderTally = { ids: Set<string>; qty: number; numbers: Set<string> };

function addTally(map: Map<string, OrderTally>, key: string, id: string, qty: number, number: string) {
  const row = map.get(key) ?? { ids: new Set<string>(), qty: 0, numbers: new Set<string>() };
  row.ids.add(id);
  row.qty += qty;
  row.numbers.add(number);
  map.set(key, row);
}

/** Master SKUs, with the styles and vendors under each one. */
productsRouter.get(
  '/master-skus',
  asyncHandler(async (req, res) => {
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const [products, lines, allocations, vendorPos] = await Promise.all([
      prisma.product.findMany({
        select: {
          id: true,
          sku: true,
          masterSku: true,
          styleId: true,
          brand: true,
          name: true,
          vendors: { select: { vendor: { select: { name: true, warehouseName: true } } } },
        },
        orderBy: { sku: 'asc' },
      }),
      prisma.purchaseOrderLine.findMany({
        select: { sku: true, productId: true, qty: true, poId: true, po: { select: { poNo: true } } },
      }),
      prisma.purchaseOrderAllocation.findMany({
        select: { productId: true, qty: true, vendorId: true, line: { select: { sku: true, poId: true } } },
      }),
      prisma.vendorPo.findMany({
        select: { id: true, number: true, salesOrderId: true, vendorId: true },
      }),
    ]);

    const groups = new Map<string, { masterSku: string; brand: string | null; skus: number; styles: Set<string>; vendors: Set<string>; haystack: string }>();
    for (const product of products) {
      const key = masterKey(product);
      const group = groups.get(key) ?? { masterSku: key, brand: product.brand, skus: 0, styles: new Set<string>(), vendors: new Set<string>(), haystack: key.toLowerCase() };
      group.skus += 1;
      if (product.styleId) group.styles.add(product.styleId);
      if (!group.brand && product.brand) group.brand = product.brand;
      for (const link of product.vendors) group.vendors.add(link.vendor.warehouseName || link.vendor.name);
      group.haystack += ` ${product.sku} ${product.styleId ?? ''} ${product.name ?? ''} ${product.brand ?? ''} ${product.vendors.map((link) => `${link.vendor.name} ${link.vendor.warehouseName ?? ''}`).join(' ')}`.toLowerCase();
      groups.set(key, group);
    }

    const lookup = masterLookup(products);
    const salesOrders = new Map<string, OrderTally>();
    const purchaseOrders = new Map<string, OrderTally>();
    for (const line of lines) {
      const key = lookup(line.productId, line.sku);
      if (key) addTally(salesOrders, key, line.poId, line.qty, line.po.poNo);
    }
    const poByPair = new Map(vendorPos.map((po) => [`${po.salesOrderId}:${po.vendorId}`, po]));
    for (const allocation of allocations) {
      const key = lookup(allocation.productId, allocation.line.sku);
      const po = poByPair.get(`${allocation.line.poId}:${allocation.vendorId}`);
      if (key && po) addTally(purchaseOrders, key, po.id, allocation.qty, po.number);
    }
    for (const group of groups.values()) {
      const orders = salesOrders.get(group.masterSku);
      const pos = purchaseOrders.get(group.masterSku);
      if (orders) group.haystack += ` ${[...orders.numbers].join(' ')}`.toLowerCase();
      if (pos) group.haystack += ` ${[...pos.numbers].join(' ')}`.toLowerCase();
    }

    const matched = [...groups.values()]
      .filter((group) => !q || group.haystack.includes(q))
      .sort((a, b) => a.masterSku.localeCompare(b.masterSku));
    const slice = matched.slice((page - 1) * MASTER_PAGE_SIZE, page * MASTER_PAGE_SIZE);
    res.json({
      total: matched.length,
      page,
      pageSize: MASTER_PAGE_SIZE,
      masterSkus: slice.map((group) => {
        const orders = salesOrders.get(group.masterSku);
        const pos = purchaseOrders.get(group.masterSku);
        return {
          masterSku: group.masterSku,
          brand: group.brand,
          skuCount: group.skus,
          styleCount: group.styles.size,
          styles: [...group.styles].sort(),
          vendors: [...group.vendors].sort(),
          salesOrderCount: orders?.ids.size ?? 0,
          salesOrderQty: orders?.qty ?? 0,
          purchaseOrderCount: pos?.ids.size ?? 0,
          purchaseOrderQty: pos?.qty ?? 0,
        };
      }),
    });
  }),
);

productsRouter.get(
  '/master-skus/:masterSku',
  asyncHandler(async (req, res) => {
    const masterSku = decodeURIComponent(String(req.params.masterSku));
    const products = await prisma.product.findMany({
      where: {
        OR: [
          { masterSku: { equals: masterSku, mode: 'insensitive' } },
          { masterSku: null, sku: { startsWith: masterSku, mode: 'insensitive' } },
        ],
      },
      include: {
        vendors: { orderBy: { position: 'asc' }, include: { vendor: { select: { id: true, name: true, warehouseName: true, isActive: true } } } },
      },
      orderBy: { sku: 'asc' },
    });
    const matched = products.filter((product) => masterKey(product).toLowerCase() === masterSku.toLowerCase());
    if (!matched.length) throw notFound('Master SKU not found');

    const styles = new Map<string, typeof matched>();
    for (const product of matched) {
      const style = product.styleId || 'No style';
      const list = styles.get(style) ?? [];
      list.push(product);
      styles.set(style, list);
    }

    const vendors = new Map<string, { id: string; name: string; warehouseName: string | null; isActive: boolean; styles: Set<string>; skuCount: number; stock: number }>();
    for (const product of matched) {
      for (const link of product.vendors) {
        const vendor = vendors.get(link.vendor.id) ?? { id: link.vendor.id, name: link.vendor.name, warehouseName: link.vendor.warehouseName, isActive: link.vendor.isActive, styles: new Set<string>(), skuCount: 0, stock: 0 };
        vendor.styles.add(product.styleId || 'No style');
        vendor.skuCount += 1;
        vendor.stock += link.inventory;
        vendors.set(link.vendor.id, vendor);
      }
    }

    const only = (values: (string | null)[]) => {
      const unique = [...new Set(values.filter((value): value is string => !!value))];
      return unique.length === 1 ? unique[0] : unique.length ? unique.join(', ') : null;
    };

    const productIds = matched.map((product) => product.id);
    const skus = matched.map((product) => product.sku);
    const lookup = masterLookup(matched);
    const [lines, allocations] = await Promise.all([
      prisma.purchaseOrderLine.findMany({
        where: {
          OR: [
            { productId: { in: productIds } },
            { productId: null, OR: skus.map((sku) => ({ sku: { equals: sku, mode: 'insensitive' as const } })) },
          ],
        },
        select: {
          sku: true,
          productId: true,
          qty: true,
          warehouseReservedQty: true,
          po: { select: { id: true, poNo: true, status: true, createdAt: true, expectedDate: true } },
        },
      }),
      prisma.purchaseOrderAllocation.findMany({
        where: { productId: { in: productIds } },
        select: {
          id: true,
          productId: true,
          qty: true,
          vendorId: true,
          line: { select: { sku: true, poId: true } },
          product: { select: { sku: true } },
        },
      }),
    ]);
    const pairs = [...new Map(allocations.map((allocation) => [`${allocation.line.poId}:${allocation.vendorId}`, { salesOrderId: allocation.line.poId, vendorId: allocation.vendorId }])).values()];
    const [vendorPos, progress] = await Promise.all([
      pairs.length
        ? prisma.vendorPo.findMany({
            where: { OR: pairs },
            select: {
              id: true,
              number: true,
              status: true,
              createdAt: true,
              salesOrderId: true,
              vendorId: true,
              vendor: { select: { id: true, name: true, warehouseName: true } },
              salesOrder: { select: { id: true, poNo: true } },
            },
          })
        : Promise.resolve([]),
      progressOf(allocations.map((allocation) => allocation.id)),
    ]);

    const salesOrders = new Map<string, { id: string; poNo: string; status: string; createdAt: Date; expectedDate: Date | null; qty: number; warehouseReservedQty: number; skus: Set<string> }>();
    const skuOrders = new Map<string, { orderedQty: number; purchaseOrderQty: number; receivedQty: number }>();
    const bumpSku = (sku: string, field: 'orderedQty' | 'purchaseOrderQty' | 'receivedQty', qty: number) => {
      const row = skuOrders.get(sku.toLowerCase()) ?? { orderedQty: 0, purchaseOrderQty: 0, receivedQty: 0 };
      row[field] += qty;
      skuOrders.set(sku.toLowerCase(), row);
    };
    for (const line of lines) {
      if (lookup(line.productId, line.sku)?.toLowerCase() !== masterSku.toLowerCase()) continue;
      const order = salesOrders.get(line.po.id) ?? { ...line.po, qty: 0, warehouseReservedQty: 0, skus: new Set<string>() };
      order.qty += line.qty;
      order.warehouseReservedQty += line.warehouseReservedQty;
      order.skus.add(line.sku);
      salesOrders.set(line.po.id, order);
      bumpSku(line.sku, 'orderedQty', line.qty);
    }

    const poByPair = new Map(vendorPos.map((po) => [`${po.salesOrderId}:${po.vendorId}`, po]));
    const purchaseOrders = new Map<string, { id: string; number: string; status: string; createdAt: Date; vendor: { id: string; name: string }; salesOrder: { id: string; poNo: string }; qty: number; received: number; outstanding: number; skus: Set<string> }>();
    for (const allocation of allocations) {
      const po = poByPair.get(`${allocation.line.poId}:${allocation.vendorId}`);
      if (!po) continue;
      const moved = progress.get(allocation.id)!;
      const received = Math.min(moved.received, allocation.qty);
      const row = purchaseOrders.get(po.id) ?? {
        id: po.id,
        number: po.number,
        status: po.status,
        createdAt: po.createdAt,
        vendor: { id: po.vendor.id, name: po.vendor.warehouseName || po.vendor.name },
        salesOrder: po.salesOrder,
        qty: 0,
        received: 0,
        outstanding: 0,
        skus: new Set<string>(),
      };
      row.qty += allocation.qty;
      row.received += received;
      row.outstanding += outstandingOf(allocation.qty, moved);
      row.skus.add(allocation.product.sku);
      purchaseOrders.set(po.id, row);
      bumpSku(allocation.product.sku, 'purchaseOrderQty', allocation.qty);
      bumpSku(allocation.product.sku, 'receivedQty', received);
    }

    const orderRows = [...salesOrders.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const poRows = [...purchaseOrders.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    res.json({
      masterSku: masterKey(matched[0]),
      brand: only(matched.map((product) => product.brand)),
      category: only(matched.map((product) => product.category)),
      fabric: only(matched.map((product) => product.fabric)),
      skuCount: matched.length,
      styleCount: styles.size,
      vendorCount: vendors.size,
      warehouseQty: matched.reduce((n, product) => n + product.warehouseQty, 0),
      salesOrderCount: orderRows.length,
      salesOrderQty: orderRows.reduce((n, order) => n + order.qty, 0),
      purchaseOrderCount: poRows.length,
      purchaseOrderQty: poRows.reduce((n, po) => n + po.qty, 0),
      receivedQty: poRows.reduce((n, po) => n + po.received, 0),
      outstandingQty: poRows.reduce((n, po) => n + po.outstanding, 0),
      vendors: [...vendors.values()]
        .map((vendor) => ({ ...vendor, styles: [...vendor.styles].sort() }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      salesOrders: orderRows.map((order) => ({
        id: order.id,
        poNo: order.poNo,
        status: order.status,
        createdAt: order.createdAt,
        expectedDate: order.expectedDate,
        qty: order.qty,
        warehouseReservedQty: order.warehouseReservedQty,
        skus: [...order.skus].sort(),
      })),
      purchaseOrders: poRows.map((po) => ({
        id: po.id,
        number: po.number,
        status: po.status,
        createdAt: po.createdAt,
        vendor: po.vendor,
        salesOrder: po.salesOrder,
        qty: po.qty,
        received: po.received,
        outstanding: po.outstanding,
        skus: [...po.skus].sort(),
      })),
      styles: [...styles.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([styleId, rows]) => ({
          styleId,
          name: only(rows.map((product) => product.name)),
          colour: only(rows.map((product) => product.colour)),
          vendors: [...new Map(rows.flatMap((product) => product.vendors.map((link) => [link.vendor.id, { id: link.vendor.id, name: link.vendor.warehouseName || link.vendor.name }]))).values()],
          skus: rows.map((product) => {
            const orders = skuOrders.get(product.sku.toLowerCase()) ?? { orderedQty: 0, purchaseOrderQty: 0, receivedQty: 0 };
            return {
              id: product.id,
              sku: product.sku,
              size: product.size,
              colour: product.colour,
              asin: product.asin,
              warehouseQty: product.warehouseQty,
              orderedQty: orders.orderedQty,
              purchaseOrderQty: orders.purchaseOrderQty,
              receivedQty: orders.receivedQty,
              vendors: product.vendors.map((link) => ({
                id: link.vendor.id,
                name: link.vendor.warehouseName || link.vendor.name,
                whRate: link.whRate === null ? null : Number(link.whRate),
                inventory: link.inventory,
              })),
            };
          }),
        })),
    });
  }),
);

productsRouter.patch(
  '/:id',
  requireRole('ADMIN', 'PURCHASE'),
  validate(itemSchema.partial()),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const previous = await prisma.product.findUnique({
      where: { id }, include: { vendors: { select: { vendorId: true } } },
    });
    if (!previous) throw notFound('Item not found');
    const { sku } = req.body;
    if (sku && (await prisma.product.findFirst({ where: { sku, NOT: { id } } }))) throw conflict('This item SKU already exists');
    const { vendors, ...fields } = req.body as Partial<z.infer<typeof itemSchema>>;
    if ('marketplace' in fields) fields.marketplace = defaultMarketplace(fields.marketplace);
    const resolve = await attributeResolver();
    await resolve(fields, previous);
    await validateItemAsin(
      fields.asin === undefined ? previous.asin : fields.asin,
      fields.marketplace === undefined ? previous.marketplace : fields.marketplace,
      vendors ?? previous.vendors,
    );
    const data = sku ? { ...fields, masterSku: masterSkuOf(sku) } : fields;
    const product = await prisma.$transaction(async (tx) => {
      if (vendors) await syncVendorLinks(tx, id, vendors);
      return tx.product.update({ where: { id }, data, include: withVendors });
    });
    res.json({ product });
  }),
);

const itemInUse = 'This item is linked to an order and cannot be deleted.';

productsRouter.delete(
  '/:id',
  requireRole('ADMIN'),
  validate(z.object({ confirmSku: z.string().min(1, 'Enter the exact SKU to confirm deletion.') })),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const { confirmSku } = req.body;
    // Match the current SKU and check order references in the delete itself. Only vendor links cascade.
    const removed = await prisma.product.deleteMany({
      where: { id, sku: confirmSku, orderLines: { none: {} }, allocations: { none: {} } },
    }).catch((err: unknown) => {
      // A concurrent order import can create a reference after the statement starts.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') throw conflict(itemInUse);
      throw err;
    });
    if (!removed.count) {
      const item = await prisma.product.findUnique({ where: { id }, select: { sku: true } });
      if (!item) throw notFound('Item not found. Refresh the list to see the latest items.');
      if (item.sku !== confirmSku) throw badRequest('The SKU does not match. Check the current SKU and try again.');
      throw conflict(itemInUse);
    }
    res.json({ ok: true });
  }),
);

/** Product master import (the "Index" sheet): upserts products by SKU. Vendors are matched by warehouse name; missing warehouses are created. */
productsRouter.post(
  '/import',
  requireRole('ADMIN', 'PURCHASE'),
  express.raw({ type: '*/*', limit: '15mb' }),
  asyncHandler(async (req, res) => {
    const fileName = String(req.query.filename ?? 'upload.xlsx');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('No file received');
    const sheet = await parseSkuSheet(req.body, fileName);

    const [vendors, saved, resolve, amazonName] = await Promise.all([
      prisma.vendor.findMany({ select: { id: true, name: true, warehouseName: true, isActive: true, marketplace: { select: { name: true } } } }),
      prisma.product.findMany({
        where: { sku: { in: [...new Set(sheet.items.map((item) => item.sku))] } },
        select: { sku: true, asin: true, marketplace: true, vendors: { select: { vendorId: true } } },
      }),
      attributeResolver(),
      ensureAmazonMarketplace(),
    ]);

    // Match Vendor columns to warehouse name (e.g. Krishnam, Glowworld).
    const vendorIds = new Map<string, string>();
    const usedNames = new Set(vendors.map((v) => v.name.trim().toLowerCase()));
    for (const v of vendors.filter((row) => row.isActive && row.warehouseName?.trim())) {
      vendorIds.set(vendorKey(v.warehouseName!), v.id);
    }

    // Collect warehouse labels from the sheet and create any that are not in Vendors yet.
    const sheetWarehouses = new Map<string, string>();
    for (const { row } of sheet.items) {
      for (let n = 1; n <= MAX_VENDORS; n++) {
        const name = pick(row, `vendor ${n}`, ...(n === 1 ? ['wh name', 'vendor', 'vendor name'] : []));
        if (!name?.trim()) continue;
        const key = vendorKey(name);
        if (key && !sheetWarehouses.has(key)) sheetWarehouses.set(key, name.trim());
      }
    }
    let clothing = await prisma.category.findFirst({ where: { name: { equals: 'Clothing', mode: 'insensitive' } } });
    if (!clothing) clothing = await prisma.category.create({ data: { name: 'Clothing' } });
    else if (!clothing.isActive) clothing = await prisma.category.update({ where: { id: clothing.id }, data: { isActive: true } });
    const amazon = await prisma.marketplace.findFirst({ where: { name: { equals: amazonName, mode: 'insensitive' } } });
    const createdWarehouses: string[] = [];
    for (const [key, label] of sheetWarehouses) {
      if (vendorIds.has(key)) continue;
      let name = label;
      if (usedNames.has(name.toLowerCase())) {
        let n = 2;
        while (usedNames.has(`${label} (${n})`.toLowerCase())) n += 1;
        name = `${label} (${n})`;
      }
      const created = await prisma.vendor.create({
        data: {
          name,
          warehouseName: label,
          categoryId: clothing.id,
          marketplaceId: amazon?.id ?? null,
          tatDays: 30,
          gstPercent: 5,
        },
      });
      vendorIds.set(key, created.id);
      usedNames.add(name.toLowerCase());
      createdWarehouses.push(label);
      vendors.push({
        id: created.id,
        name: created.name,
        warehouseName: created.warehouseName,
        isActive: true,
        marketplace: amazon ? { name: amazon.name } : null,
      });
    }

    const vendorMarkets = new Map(vendors.map((v) => [v.id, v.marketplace?.name]));
    const existing = new Map(saved.map((item) => [item.sku, item]));
    const { groups, skippedRows } = await groupSkuRows(sheet, vendorIds, (fields, sku) => resolve(fields, existing.get(sku)));
    const unknownVendors = new Set<string>();
    const missingRates = new Set<string>();
    let uploadId: string | undefined;
    let created = 0;
    let updated = 0;
    let importedRows = 0;

    try {
      for (const group of groups.values()) {
        const { sku, data, rowNumbers } = group;
        const previous = existing.get(sku);
        // Apply every matched warehouse rate. Unknown / blank TP columns are warnings only.
        const offers = Array.from(group.rates, ([vendorId, whRate]) => ({ vendorId, whRate }));
        const keepLinks = !offers.length;
        const links = keepLinks ? previous?.vendors ?? [] : offers;
        const skipGroup = (reason: string) => {
          for (const rowNumber of rowNumbers) skippedRows.push({ rowNumber, sku, reason });
        };

        if (missingAmazonAsin(data.asin ?? previous?.asin, data.marketplace ?? previous?.marketplace,
          links.map((link) => vendorMarkets.get(link.vendorId)))) {
          skipGroup('Missing ASIN for an Amazon item.');
          continue;
        }

        // Each SKU and its offers commit together. Create history with the first successful SKU only.
        try {
          uploadId = await prisma.$transaction(async (tx): Promise<string> => {
            const id = uploadId ?? (await tx.itemUpload.create({ data: { fileName, createdById: req.user!.id } })).id;
            const product = await tx.product.upsert({
              where: { sku },
              create: { sku, ...data, uploadId: id },
              update: { ...data, uploadId: id },
            });
            if (!keepLinks) await syncVendorLinks(tx, product.id, offers);
            return id;
          });
        } catch (error) {
          if (error instanceof HttpError && error.status === 409) {
            skipGroup(error.message);
            continue;
          }
          if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2003', 'P2025'].includes(error.code)) {
            skipGroup('A vendor or master data entry changed during import. Check the values and retry.');
            continue;
          }
          throw error;
        }
        previous ? updated++ : created++;
        importedRows += rowNumbers.length;
        group.unknownVendors.forEach((name) => unknownVendors.add(name));
        group.missingRates.forEach((entry) => missingRates.add(entry));
      }
    } finally {
      if (uploadId) {
        await prisma.itemUpload.update({ where: { id: uploadId }, data: { created, updated, skipped: skippedRows.length } });
      }
    }

    skippedRows.sort((a, b) => a.rowNumber - b.rowNumber);
    const report = {
      uploadId, created, updated, importedRows, skipped: skippedRows.length, skippedRows,
      unknownVendors: [...unknownVendors], missingRates: [...missingRates],
      createdVendors: createdWarehouses,
    };
    if (!uploadId) {
      const first = skippedRows[0]!;
      res.status(400).json({ ...report, error: `Nothing imported. Row ${first.rowNumber} — ${first.reason}` });
      return;
    }
    res.json(report);
  }),
);
