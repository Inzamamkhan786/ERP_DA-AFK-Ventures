import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';

export const vendorStockRouter = Router();

vendorStockRouter.use(requireAuth, requireRole('VENDOR'));
vendorStockRouter.use(asyncHandler(async (req, _res, next) => {
  if (!req.user?.vendorId) throw badRequest('This account is not linked to a vendor');
  const vendor = await prisma.vendor.findUnique({ where: { id: req.user.vendorId }, select: { isActive: true } });
  if (!vendor?.isActive) throw badRequest('This vendor is inactive');
  next();
}));

vendorStockRouter.get('/', asyncHandler(async (req, res) => {
  const vendorId = req.user!.vendorId!;
  const q = String(req.query.q ?? '').trim();
  const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
  const pageSize = 100;
  const where = {
    vendorId,
    ...(q ? { product: { OR: [
      { sku: { contains: q, mode: 'insensitive' as const } },
      { name: { contains: q, mode: 'insensitive' as const } },
      { asin: { contains: q, mode: 'insensitive' as const } },
    ] } } : {}),
  };
  const [vendor, total, unreported, links] = await Promise.all([
    prisma.vendor.findUnique({ where: { id: vendorId }, select: { id: true, name: true } }),
    prisma.productVendor.count({ where }),
    prisma.productVendor.count({ where: { vendorId, stockReportedAt: null } }),
    prisma.productVendor.findMany({
      where,
      orderBy: { product: { sku: 'asc' } },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { product: { select: { id: true, sku: true, asin: true, name: true, masterSku: true } } },
    }),
  ]);
  res.json({ vendor, total, unreported, page, pageSize, items: links.map((link) => ({
    productId: link.productId,
    sku: link.product.sku,
    asin: link.product.asin,
    name: link.product.name,
    masterSku: link.product.masterSku,
    whRate: link.whRate,
    inventory: link.inventory,
    stockReportedAt: link.stockReportedAt,
  })) });
}));

const stockSchema = z.object({
  inventory: z.number().int().min(0),
  expectedInventory: z.number().int().min(0),
}).strict();

vendorStockRouter.patch('/:productId', validate(stockSchema), asyncHandler(async (req, res) => {
  const productId = String(req.params.productId);
  const vendorId = req.user!.vendorId!;
  const existing = await prisma.productVendor.findUnique({ where: { productId_vendorId: { productId, vendorId } } });
  if (!existing) throw notFound('SKU is not linked to your vendor account');
  const updated = await prisma.productVendor.updateMany({
    where: { productId, vendorId, inventory: req.body.expectedInventory, stockReportedAt: existing.stockReportedAt },
    data: { inventory: req.body.inventory, stockReportedAt: new Date() },
  });
  if (!updated.count) throw conflict('Stock changed since you opened this page. Refresh and enter the current quantity.');
  const stock = await prisma.productVendor.findUniqueOrThrow({ where: { productId_vendorId: { productId, vendorId } }, select: { inventory: true, stockReportedAt: true } });
  res.json({ stock });
}));
