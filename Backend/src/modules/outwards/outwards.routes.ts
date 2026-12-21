import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { consumeWarehouseForOutward } from '../../shared/warehouse-stock.js';

export const outwardsRouter = Router();
outwardsRouter.use(requireAuth, requireRole('ADMIN', 'WAREHOUSE', 'PURCHASE', 'SALES', 'ACCOUNTS'));

async function outwardedByLine(lineIds: string[]) {
  if (!lineIds.length) return new Map<string, number>();
  const rows = await prisma.outwardLine.groupBy({
    by: ['lineId'],
    where: { lineId: { in: lineIds } },
    _sum: { qty: true },
  });
  return new Map(rows.map((r) => [r.lineId, r._sum.qty ?? 0]));
}

outwardsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const outwards = await prisma.outward.findMany({
      orderBy: { seq: 'desc' },
      include: {
        salesOrder: { select: { id: true, poNo: true } },
        lines: { select: { qty: true } },
      },
    });
    res.json({
      outwards: outwards.map((o) => ({
        id: o.id,
        number: o.number,
        challanNo: o.challanNo,
        vehicleNo: o.vehicleNo,
        sentAt: o.sentAt,
        salesOrder: o.salesOrder,
        units: o.lines.reduce((n, l) => n + l.qty, 0),
        lineCount: o.lines.length,
      })),
    });
  }),
);

/** Confirmed sales orders that still have units to share to Cocoblue. */
outwardsRouter.get(
  '/ready',
  requireRole('WAREHOUSE'),
  asyncHandler(async (_req, res) => {
    const orders = await prisma.purchaseOrder.findMany({
      where: { status: 'CONFIRMED' },
      orderBy: { confirmedAt: 'desc' },
      include: {
        lines: {
          orderBy: { sku: 'asc' },
          select: {
            id: true,
            sku: true,
            asin: true,
            title: true,
            qty: true,
            productId: true,
            warehouseReservedQty: true,
            product: { select: { warehouseQty: true } },
          },
        },
      },
    });
    const lineIds = orders.flatMap((o) => o.lines.map((l) => l.id));
    const outwarded = await outwardedByLine(lineIds);

    const ready = orders
      .map((order) => {
        const lines = order.lines.map((line) => {
          const sent = outwarded.get(line.id) ?? 0;
          const remaining = Math.max(0, line.qty - sent);
          const heldLeft = Math.max(0, line.warehouseReservedQty - sent);
          const free = line.product?.warehouseQty ?? 0;
          const available = Math.min(remaining, heldLeft + free);
          return {
            id: line.id,
            sku: line.sku,
            asin: line.asin,
            title: line.title,
            ordered: line.qty,
            outwarded: sent,
            remaining,
            warehouseReservedQty: line.warehouseReservedQty,
            warehouseQty: free,
            available,
          };
        }).filter((l) => l.available > 0);
        const availableUnits = lines.reduce((n, l) => n + l.available, 0);
        return {
          id: order.id,
          poNo: order.poNo,
          confirmedAt: order.confirmedAt,
          lines,
          availableUnits,
          lineCount: lines.length,
        };
      })
      .filter((o) => o.availableUnits > 0);

    res.json({ salesOrders: ready });
  }),
);

outwardsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const outward = await prisma.outward.findUnique({
      where: { id: String(req.params.id) },
      include: {
        salesOrder: { select: { id: true, poNo: true } },
        lines: {
          include: {
            line: { select: { sku: true, asin: true, title: true, qty: true } },
          },
        },
      },
    });
    if (!outward) throw notFound('Outward GRN not found');
    res.json({
      outward: {
        id: outward.id,
        number: outward.number,
        challanNo: outward.challanNo,
        vehicleNo: outward.vehicleNo,
        note: outward.note,
        sentAt: outward.sentAt,
        salesOrder: outward.salesOrder,
        lines: outward.lines.map((l) => ({
          id: l.id,
          lineId: l.lineId,
          sku: l.line.sku,
          asin: l.line.asin,
          title: l.line.title,
          ordered: l.line.qty,
          qty: l.qty,
        })),
        units: outward.lines.reduce((n, l) => n + l.qty, 0),
      },
    });
  }),
);

const createSchema = z.object({
  salesOrderId: z.string().uuid(),
  challanNo: z.string().trim().max(100).nullish().transform((v) => v || null),
  vehicleNo: z.string().trim().max(100).nullish().transform((v) => v || null),
  note: z.string().trim().max(500).nullish().transform((v) => v || null),
  lines: z.array(z.object({
    lineId: z.string().uuid(),
    qty: z.number().int().positive(),
  })).min(1),
});

outwardsRouter.post(
  '/',
  requireRole('WAREHOUSE'),
  validate(createSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof createSchema>;

    const created = await prisma.$transaction(async (tx) => {
      const order = await tx.purchaseOrder.findUnique({
        where: { id: body.salesOrderId },
        include: {
          lines: {
            select: {
              id: true,
              sku: true,
              qty: true,
              productId: true,
              warehouseReservedQty: true,
            },
          },
          _count: { select: { outwards: true } },
        },
      });
      if (!order) throw notFound('Sales order not found');
      if (order.status !== 'CONFIRMED') throw conflict('Confirm the sales order before sharing stock to Cocoblue');

      const byId = new Map(order.lines.map((l) => [l.id, l]));
      const wanted = new Map<string, number>();
      for (const row of body.lines) {
        wanted.set(row.lineId, (wanted.get(row.lineId) ?? 0) + row.qty);
      }

      const lineIds = [...wanted.keys()];
      for (const lineId of lineIds) {
        if (!byId.has(lineId)) throw badRequest('A line is not on this sales order');
      }

      const prior = await tx.outwardLine.groupBy({
        by: ['lineId'],
        where: { lineId: { in: lineIds } },
        _sum: { qty: true },
      });
      const already = new Map(prior.map((r) => [r.lineId, r._sum.qty ?? 0]));

      for (const [lineId, qty] of wanted) {
        const line = byId.get(lineId)!;
        if (!line.productId) throw badRequest(`${line.sku}: SKU is not linked to Items`);
        const sent = already.get(lineId) ?? 0;
        if (sent + qty > line.qty) {
          throw badRequest(`${line.sku}: only ${line.qty - sent} units remain to share to Cocoblue`);
        }
        try {
          await consumeWarehouseForOutward(tx, line.productId, qty, line.warehouseReservedQty, sent);
        } catch (e) {
          throw badRequest(e instanceof Error ? e.message : 'Not enough warehouse stock');
        }
      }

      const seq = order._count.outwards + 1;
      const number = `${order.poNo}-OG${seq}`;

      return tx.outward.create({
        data: {
          number,
          salesOrderId: order.id,
          challanNo: body.challanNo,
          vehicleNo: body.vehicleNo,
          note: body.note,
          createdById: req.user!.id,
          lines: {
            create: [...wanted.entries()].map(([lineId, qty]) => ({
              lineId,
              productId: byId.get(lineId)!.productId!,
              qty,
            })),
          },
        },
        select: { id: true, number: true },
      });
    });

    res.status(201).json(created);
  }),
);
