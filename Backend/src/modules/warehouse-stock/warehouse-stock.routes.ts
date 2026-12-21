import { Router } from 'express';
import { prisma } from '../../shared/db.js';
import { asyncHandler, requireAuth, requireRole } from '../../shared/middleware.js';

export const warehouseStockRouter = Router();
warehouseStockRouter.use(requireAuth, requireRole('ADMIN', 'WAREHOUSE', 'PURCHASE', 'SALES', 'ACCOUNTS'));

const PAGE_SIZE = 100;

/**
 * Free + held stock at the DA AFK main warehouse.
 * Free increases on inward GRN and decreases on outward (and on segregation hold).
 * Held is qty reserved for Cocoblue sales orders not yet fully shared outward.
 */
warehouseStockRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = String(req.query.q ?? '').trim();
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const view = String(req.query.view ?? 'in-stock'); // in-stock | all

    const search = q
      ? {
          OR: [
            { sku: { contains: q, mode: 'insensitive' as const } },
            { name: { contains: q, mode: 'insensitive' as const } },
            { asin: { contains: q, mode: 'insensitive' as const } },
            { masterSku: { contains: q, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const products = await prisma.product.findMany({
      where: search,
      orderBy: { sku: 'asc' },
      select: {
        id: true,
        sku: true,
        asin: true,
        name: true,
        masterSku: true,
        warehouseQty: true,
        orderLines: {
          select: {
            id: true,
            warehouseReservedQty: true,
            outwardLines: { select: { qty: true } },
          },
        },
      },
    });

    const rows = products.map((p) => {
      const held = p.orderLines.reduce((n, line) => {
        const outwarded = line.outwardLines.reduce((s, o) => s + o.qty, 0);
        return n + Math.max(0, line.warehouseReservedQty - outwarded);
      }, 0);
      const free = p.warehouseQty;
      return {
        productId: p.id,
        sku: p.sku,
        asin: p.asin,
        name: p.name,
        masterSku: p.masterSku,
        free,
        held,
        total: free + held,
      };
    });

    const filtered = view === 'all' ? rows : rows.filter((r) => r.total > 0);
    const total = filtered.length;
    const items = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const inStock = rows.filter((r) => r.total > 0).length;
    const freeUnits = rows.reduce((n, r) => n + r.free, 0);
    const heldUnits = rows.reduce((n, r) => n + r.held, 0);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      total,
      page,
      pageSize: PAGE_SIZE,
      inStock,
      freeUnits,
      heldUnits,
      items,
      asOf: new Date().toISOString(),
    });
  }),
);
