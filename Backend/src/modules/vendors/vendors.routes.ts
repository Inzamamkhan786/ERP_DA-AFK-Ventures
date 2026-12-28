import express, { Router } from 'express';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { num, parseSheet, pick, sheetRowNumber } from '../../shared/sheet.js';
import { phone as mobile } from '../auth/auth.schema.js';

export const vendorsRouter = Router();

vendorsRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS'));

const text = z.string().trim().nullish().transform((v) => v || null);

const schema = z.object({
  name: z.string().trim().min(1),
  warehouseName: text,
  address: text,
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .nullish()
    .transform((v) => v || null),
  gstPercent: z.coerce.number().nullish().transform((v) => v ?? null),
  tatDays: z.coerce.number().int('TAT must be whole days').min(0, 'TAT cannot be negative').max(365).nullish().transform((v) => v ?? null),
  categoryId: text,
  marketplaceId: text,
  poChannelId: text,
  isActive: z.boolean().optional(),
});

const password = z.string().min(8, 'Password must be at least 8 characters').max(72);

/** The vendor's mobile number is its login; the password is set by the admin when adding the vendor. */
const createSchema = schema.extend({ phone: mobile, password });
const updateSchema = schema.partial().extend({ phone: mobile.optional(), password: password.optional() });

type VendorChoices = Pick<z.infer<typeof schema>, 'categoryId' | 'marketplaceId' | 'poChannelId'>;

async function checkChoices(data: Partial<VendorChoices>, previous?: VendorChoices) {
  const active = { isActive: true };
  if (data.categoryId && data.categoryId !== previous?.categoryId &&
      !await prisma.category.findFirst({ where: { id: data.categoryId, ...active } })) {
    throw conflict('Select an active category.');
  }
  if (data.marketplaceId && data.marketplaceId !== previous?.marketplaceId &&
      !await prisma.marketplace.findFirst({ where: { id: data.marketplaceId, ...active } })) {
    throw conflict('Select an active marketplace.');
  }
  if (data.poChannelId && data.poChannelId !== previous?.poChannelId &&
      !await prisma.poChannel.findFirst({ where: { id: data.poChannelId, ...active } })) {
    throw conflict('Select an active PO channel.');
  }
}

vendorsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const vendors = await prisma.vendor.findMany({
      orderBy: { name: 'asc' },
      include: {
        category: true,
        marketplace: true,
        poChannel: true,
        _count: { select: { productLinks: true } },
      },
    });
    res.json({ vendors });
  }),
);

/** Sample sheet matching the bulk vendor import columns. */
vendorsRouter.get(
  '/sample',
  requireRole('ADMIN'),
  asyncHandler(async (_req, res) => {
    const [category, marketplace, channel] = await Promise.all([
      prisma.category.findFirst({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { name: true } }),
      prisma.marketplace.findFirst({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { name: true } }),
      prisma.poChannel.findFirst({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { name: true } }),
    ]);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Vendors');
    ws.columns = [
      { header: 'Name', key: 'name', width: 24 },
      { header: 'Warehouse name', key: 'warehouse', width: 22 },
      { header: 'Mobile number', key: 'phone', width: 16 },
      { header: 'Password', key: 'password', width: 14 },
      { header: 'GSTIN', key: 'gstin', width: 18 },
      { header: 'GST %', key: 'gst', width: 10 },
      { header: 'TAT (days)', key: 'tat', width: 12 },
      { header: 'Category', key: 'category', width: 16 },
      { header: 'Marketplace', key: 'marketplace', width: 16 },
      { header: 'PO channel', key: 'channel', width: 16 },
    ];
    ws.getRow(1).font = { bold: true };
    ws.getColumn('phone').numFmt = '@';
    ws.getColumn('password').numFmt = '@';
    ws.getColumn('gstin').numFmt = '@';
    ws.addRow({
      name: 'Sample Traders',
      warehouse: 'Sample Warehouse',
      phone: '9876543210',
      password: 'password1',
      gstin: '',
      gst: 18,
      tat: 7,
      category: category?.name ?? 'Clothes',
      marketplace: marketplace?.name ?? 'Amazon',
      channel: channel?.name ?? 'Cocoblue',
    });

    const help = wb.addWorksheet('Instructions');
    help.getColumn(1).width = 110;
    for (const line of [
      'Fill the "Vendors" sheet, one row per vendor. Keep the header row and replace the sample row with your own.',
      'Name, Mobile number and Password are required. Password must be at least 8 characters.',
      'Mobile number becomes the vendor login. Use a 10-digit Indian mobile (6–9…).',
      'Category, Marketplace and PO channel must match names already in Master data (case does not matter). Leave blank to skip. Clothes / Cloths are treated as Clothing.',
      'GSTIN and GST % are optional. Blank GSTIN is allowed on more than one vendor.',
      'Valid rows are saved. Skipped rows list a reason so you can correct them and upload again.',
      'A name, phone or GSTIN that already exists is skipped (nothing is overwritten).',
    ]) {
      help.addRow([line]);
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="vendor-sample-sheet.xlsx"');
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }),
);

/**
 * Bulk-create vendors from an Excel sheet. Each valid row creates a vendor and its login.
 * Existing name / phone / GSTIN rows are skipped with a reason; nothing is overwritten.
 */
vendorsRouter.post(
  '/import',
  requireRole('ADMIN'),
  express.raw({ type: '*/*', limit: '10mb' }),
  asyncHandler(async (req, res) => {
    const fileName = String(req.query.filename ?? 'vendors.xlsx');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('No file received');

    const rows = await parseSheet(req.body, fileName);
    if (!rows.length) throw badRequest('The sheet has no data rows');

    // Clothes / Cloths in vendor sheets mean Clothing (the category used for Amazon apparel)
    const normalizeCategory = (raw: string) => {
      const text = raw.trim();
      if (/^clothes?$|^clothing$/i.test(text)) return 'Clothing';
      return text;
    };
    let clothing = await prisma.category.findFirst({ where: { name: { equals: 'Clothing', mode: 'insensitive' } } });
    if (!clothing) clothing = await prisma.category.create({ data: { name: 'Clothing' } });
    else if (!clothing.isActive) clothing = await prisma.category.update({ where: { id: clothing.id }, data: { isActive: true } });

    const [categories, marketplaces, channels, existing] = await Promise.all([
      prisma.category.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
      prisma.marketplace.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
      prisma.poChannel.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
      prisma.vendor.findMany({ select: { name: true, phone: true, gstin: true } }),
    ]);
    const categoryOf = new Map(categories.map((c) => [c.name.trim().toLowerCase(), c.id]));
    categoryOf.set('clothes', clothing.id);
    categoryOf.set('cloths', clothing.id);
    categoryOf.set('cloth', clothing.id);
    categoryOf.set('clothing', clothing.id);
    const marketplaceOf = new Map(marketplaces.map((m) => [m.name.trim().toLowerCase(), m.id]));
    const channelOf = new Map(channels.map((c) => [c.name.trim().toLowerCase(), c.id]));
    const usedNames = new Set(existing.map((v) => v.name.trim().toLowerCase()));
    const usedPhones = new Set(existing.map((v) => v.phone).filter((p): p is string => !!p));
    const usedGstins = new Set(existing.map((v) => v.gstin).filter((g): g is string => !!g).map((g) => g.toUpperCase()));
    const usedLogins = new Set((await prisma.user.findMany({ select: { phone: true } })).map((u) => u.phone));

    type Skipped = { rowNumber: number; name: string; reason: string };
    const skippedRows: Skipped[] = [];
    let created = 0;

    for (const row of rows) {
      const rowNumber = row[sheetRowNumber];
      const name = pick(row, 'name', 'vendor', 'vendor name').trim();
      const warehouseName = pick(row, 'warehouse name', 'warehouse').trim() || null;
      const phoneRaw = pick(row, 'mobile number', 'mobile', 'phone', 'phone number');
      const plain = pick(row, 'password');
      const gstinRaw = pick(row, 'gstin').trim().toUpperCase() || null;
      const gstRaw = pick(row, 'gst %', 'gst', 'gst percent', 'gst percentage');
      const tatRaw = pick(row, 'tat (days)', 'tat', 'tat days');
      const categoryName = pick(row, 'category');
      const marketplaceName = pick(row, 'marketplace');
      const channelName = pick(row, 'po channel', 'pochannel', 'channel');

      const skip = (reason: string) => {
        skippedRows.push({ rowNumber, name: name || `(row ${rowNumber})`, reason });
      };

      if (!name) {
        skip('Name is required');
        continue;
      }

      let phone: string;
      try {
        phone = mobile.parse(phoneRaw);
      } catch {
        skip('Enter a valid 10-digit mobile number');
        continue;
      }

      let passwordOk: string;
      try {
        passwordOk = z.string().min(8, 'Password must be at least 8 characters').max(72).parse(plain);
      } catch (e) {
        skip(e instanceof z.ZodError ? e.issues[0]?.message ?? 'Password is invalid' : 'Password must be at least 8 characters');
        continue;
      }

      let gstPercent: number | null = null;
      if (gstRaw) {
        const n = num(gstRaw);
        if (!Number.isFinite(n) || n < 0 || n > 100) {
          skip('GST % must be a number between 0 and 100');
          continue;
        }
        gstPercent = n;
      }

      let tatDays: number | null = null;
      if (tatRaw) {
        const n = num(tatRaw);
        if (!Number.isInteger(n) || n < 0 || n > 365) {
          skip('TAT must be whole days from 0 to 365');
          continue;
        }
        tatDays = n;
      }

      let categoryId: string | null = null;
      if (categoryName) {
        const normalized = normalizeCategory(categoryName);
        categoryId = categoryOf.get(normalized.toLowerCase()) ?? null;
        if (!categoryId) {
          skip(`Unknown category "${categoryName}". Add it in Master data first.`);
          continue;
        }
      }

      let marketplaceId: string | null = null;
      if (marketplaceName) {
        marketplaceId = marketplaceOf.get(marketplaceName.trim().toLowerCase()) ?? null;
        if (!marketplaceId) {
          skip(`Unknown marketplace "${marketplaceName}". Add it in Master data first.`);
          continue;
        }
      }

      let poChannelId: string | null = null;
      if (channelName) {
        poChannelId = channelOf.get(channelName.trim().toLowerCase()) ?? null;
        if (!poChannelId) {
          skip(`Unknown PO channel "${channelName}". Add it in Master data first.`);
          continue;
        }
      }

      const nameKey = name.toLowerCase();
      if (usedNames.has(nameKey)) {
        skip('A vendor with this name already exists');
        continue;
      }
      if (usedPhones.has(phone) || usedLogins.has(phone)) {
        skip('This phone number is already used');
        continue;
      }
      if (gstinRaw && usedGstins.has(gstinRaw)) {
        skip('A vendor with this GSTIN already exists');
        continue;
      }

      try {
        await prisma.$transaction(async (tx) => {
          const vendor = await tx.vendor.create({
            data: {
              name,
              warehouseName,
              phone,
              gstin: gstinRaw,
              gstPercent,
              tatDays,
              categoryId,
              marketplaceId,
              poChannelId,
            },
          });
          await tx.user.create({
            data: { name, phone, password: passwordOk, role: 'VENDOR', vendorId: vendor.id },
          });
        });
      } catch {
        skip('Could not save this row. Check for duplicates and try again.');
        continue;
      }

      usedNames.add(nameKey);
      usedPhones.add(phone);
      usedLogins.add(phone);
      if (gstinRaw) usedGstins.add(gstinRaw);
      created++;
    }

    skippedRows.sort((a, b) => a.rowNumber - b.rowNumber);
    const report = { fileName, created, skipped: skippedRows.length, skippedRows };
    if (!created) {
      const first = skippedRows[0];
      res.status(400).json({
        ...report,
        error: first ? `Nothing imported. Row ${first.rowNumber} — ${first.reason}` : 'Nothing imported.',
      });
      return;
    }
    res.status(201).json(report);
  }),
);

const PAGE_SIZE = 100;

/** The vendor login's current password, for admins only (null for a login whose password was set before passwords were kept viewable). */
vendorsRouter.get(
  '/:id/password',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const login = await prisma.user.findUnique({ where: { vendorId: String(req.params.id) } });
    res.json({ password: login?.password ?? null });
  }),
);

/** How many of the vendor's purchase orders are not fully received yet, shown before an admin disables the vendor. */
vendorsRouter.get(
  '/:id/unfinished-orders',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const count = await prisma.vendorPo.count({ where: { vendorId: String(req.params.id), status: { not: 'RECEIVED' } } });
    res.json({ count });
  }),
);

/** One vendor with its details, and the SKUs assigned to it (with this vendor's Wh TP). */
vendorsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const vendor = await prisma.vendor.findUnique({
      where: { id },
      include: { category: true, marketplace: true, poChannel: true },
    });
    if (!vendor) throw notFound('Vendor not found');

    const q = String(req.query.q ?? '').trim();
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const where = {
      vendorId: id,
      ...(q
        ? {
            product: {
              OR: [
                { sku: { contains: q, mode: 'insensitive' as const } },
                { name: { contains: q, mode: 'insensitive' as const } },
                { asin: { contains: q, mode: 'insensitive' as const } },
              ],
            },
          }
        : {}),
    };
    const [total, links] = await Promise.all([
      prisma.productVendor.count({ where }),
      prisma.productVendor.findMany({
        where,
        orderBy: { product: { sku: 'asc' } },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: { product: true },
      }),
    ]);
    res.json({
      vendor,
      total,
      page,
      pageSize: PAGE_SIZE,
      items: links.map((l) => ({ ...l.product, position: l.position, whRate: l.whRate, inventory: l.inventory, stockReportedAt: l.stockReportedAt })),
    });
  }),
);

/** Name, GSTIN and phone must each be unique across vendors (blank GSTIN is allowed more than once). */
async function assertUnique(data: { name?: string; gstin?: string | null; phone?: string }, exceptId?: string) {
  const checks = [
    ['name', data.name, 'A vendor with this name already exists'],
    ['gstin', data.gstin, 'A vendor with this GSTIN already exists'],
    ['phone', data.phone, 'A vendor with this phone number already exists'],
  ] as const;
  for (const [field, value, message] of checks) {
    if (value && (await prisma.vendor.findFirst({ where: { [field]: value, ...(exceptId ? { NOT: { id: exceptId } } : {}) } }))) {
      throw conflict(message);
    }
  }
  // the phone is also a login, so no other account may use it
  if (data.phone) {
    const owner = await prisma.user.findUnique({ where: { phone: data.phone } });
    if (owner && owner.vendorId !== exceptId) throw conflict('This phone number is already used by another account');
  }
}

vendorsRouter.post(
  '/',
  requireRole('ADMIN'),
  validate(createSchema),
  asyncHandler(async (req, res) => {
    const { password: plain, ...data } = req.body as z.infer<typeof createSchema>;
    await checkChoices(data);
    await assertUnique(data);
    // the vendor and its login are created together
    const vendor = await prisma.$transaction(async (tx) => {
      const created = await tx.vendor.create({ data });
      await tx.user.create({ data: { name: data.name, phone: data.phone, password: plain, role: 'VENDOR', vendorId: created.id } });
      return created;
    });
    res.status(201).json({ vendor });
  }),
);

vendorsRouter.patch(
  '/:id',
  requireRole('ADMIN'),
  validate(updateSchema),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const existing = await prisma.vendor.findUnique({ where: { id } });
    if (!existing) throw notFound('Vendor not found');
    const { password: plain, ...data } = req.body as z.infer<typeof updateSchema>;
    await checkChoices(data, existing);
    await assertUnique(data, id);

    const vendor = await prisma.$transaction(async (tx) => {
      const updated = await tx.vendor.update({ where: { id }, data });
      const login = await tx.user.findUnique({ where: { vendorId: id } });
      const loginPhone = updated.phone;
      if (login) {
        // keep the login in step with the vendor: number, name, active state, and a new password if one was given
        await tx.user.update({
          where: { id: login.id },
          data: {
            name: updated.name,
            isActive: updated.isActive,
            ...(loginPhone ? { phone: loginPhone } : {}),
            ...(plain ? { password: plain, passwordHash: null } : {}),
          },
        });
      } else if (plain) {
        // an older vendor with no login yet gets one as soon as a password is set
        if (!loginPhone) throw conflict('Add the vendor\'s mobile number to create its login');
        await tx.user.create({ data: { name: updated.name, phone: loginPhone, password: plain, role: 'VENDOR', vendorId: id, isActive: updated.isActive } });
      }
      return updated;
    });
    res.json({ vendor });
  }),
);
