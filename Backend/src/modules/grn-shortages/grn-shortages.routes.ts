import { Router } from 'express';
import type { Request } from 'express';
import { prisma } from '../../shared/db.js';
import { forbidden } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole } from '../../shared/middleware.js';

export const grnShortagesRouter = Router();
grnShortagesRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'WAREHOUSE', 'ACCOUNTS', 'VENDOR'));

type ShortageStatus = 'STILL_SHORT' | 'PARTLY_SENT' | 'SENT_AGAIN' | 'MADE_UP';

async function visibleTo(req: Request) {
  if (req.user!.role !== 'VENDOR') return {};
  if (!req.user!.vendorId) throw forbidden('This account is not linked to a vendor');
  return { vendorPo: { vendorId: req.user!.vendorId } };
}

/** Later units count as replacements when the vendor sent no more than the short quantity. A larger later send first covers units that had not been sent yet. */
function replacementQty(laterQty: number, short: number, stillToSend: number) {
  if (laterQty <= short) return laterQty;
  return Math.max(0, laterQty - stillToSend);
}

function statusOf(short: number, replacementSent: number, replacementReceived: number): ShortageStatus {
  if (replacementReceived >= short) return 'MADE_UP';
  if (replacementSent >= short) return 'SENT_AGAIN';
  if (replacementSent > 0) return 'PARTLY_SENT';
  return 'STILL_SHORT';
}

grnShortagesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const dispatches = await prisma.dispatch.findMany({
      where: await visibleTo(req),
      select: {
        id: true,
        number: true,
        dispatchedAt: true,
        vendorPo: {
          select: {
            id: true,
            number: true,
            vendor: { select: { id: true, name: true, warehouseName: true } },
            salesOrder: { select: { id: true, poNo: true } },
          },
        },
        lines: {
          select: {
            allocationId: true,
            qty: true,
            allocation: {
              select: {
                qty: true,
                line: { select: { sku: true, asin: true, title: true, productId: true } },
              },
            },
          },
        },
        grn: {
          select: {
            id: true,
            number: true,
            receivedAt: true,
            lines: { select: { allocationId: true, receivedQty: true } },
          },
        },
      },
      orderBy: { dispatchedAt: 'asc' },
    });

    const productIds = [...new Set(dispatches.flatMap((d) => d.lines.map((l) => l.allocation.line.productId).filter((id): id is string => !!id)))];
    const products = new Map((await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, asin: true } })).map((p) => [p.id, p]));

    const byAllocation = new Map<string, typeof dispatches>();
    for (const dispatch of dispatches) {
      for (const line of dispatch.lines) {
        const list = byAllocation.get(line.allocationId) ?? [];
        if (!list.includes(dispatch)) list.push(dispatch);
        byAllocation.set(line.allocationId, list);
      }
    }

    const rows = [];
    for (const dispatch of dispatches) {
      if (!dispatch.grn) continue;
      const received = new Map(dispatch.grn.lines.map((l) => [l.allocationId, l.receivedQty]));
      for (const line of dispatch.lines) {
        const receivedQty = received.get(line.allocationId) ?? 0;
        const short = line.qty - receivedQty;
        if (short <= 0) continue;

        const history = byAllocation.get(line.allocationId) ?? [];
        const dispatchedByGrn = history
          .filter((d) => d.dispatchedAt <= dispatch.grn!.receivedAt)
          .reduce((n, d) => n + (d.lines.find((l) => l.allocationId === line.allocationId)?.qty ?? 0), 0);
        const stillToSend = Math.max(0, line.allocation.qty - dispatchedByGrn);
        const later = history.filter((d) => d.dispatchedAt > dispatch.grn!.receivedAt);
        const laterSent = later.reduce((n, d) => n + (d.lines.find((l) => l.allocationId === line.allocationId)?.qty ?? 0), 0);
        const laterReceived = later.reduce((n, d) => {
          if (!d.grn) return n;
          return n + (d.grn.lines.find((l) => l.allocationId === line.allocationId)?.receivedQty ?? 0);
        }, 0);
        const replacementSent = Math.min(short, replacementQty(laterSent, short, stillToSend));
        const replacementReceived = Math.min(replacementSent, replacementQty(laterReceived, short, stillToSend));
        const product = line.allocation.line.productId ? products.get(line.allocation.line.productId) : undefined;

        rows.push({
          id: `${dispatch.grn.id}:${line.allocationId}`,
          status: statusOf(short, replacementSent, replacementReceived),
          short,
          sent: line.qty,
          received: receivedQty,
          stillShort: Math.max(0, short - replacementReceived),
          replacementSent,
          replacementReceived,
          sku: line.allocation.line.sku,
          asin: line.allocation.line.asin || product?.asin || null,
          title: line.allocation.line.title || product?.name || null,
          grn: { id: dispatch.grn.id, number: dispatch.grn.number, receivedAt: dispatch.grn.receivedAt },
          dispatch: { id: dispatch.id, number: dispatch.number },
          purchaseOrder: { id: dispatch.vendorPo.id, number: dispatch.vendorPo.number },
          vendor: dispatch.vendorPo.vendor,
          salesOrder: dispatch.vendorPo.salesOrder,
        });
      }
    }

    rows.sort((a, b) => Date.parse(b.grn.receivedAt) - Date.parse(a.grn.receivedAt) || a.sku.localeCompare(b.sku));
    res.json({
      shortages: rows,
      summary: {
        stillShort: rows.filter((r) => r.status === 'STILL_SHORT' || r.status === 'PARTLY_SENT').reduce((n, r) => n + r.stillShort, 0),
        sentAgain: rows.filter((r) => r.status === 'SENT_AGAIN').length,
        madeUp: rows.filter((r) => r.status === 'MADE_UP').length,
        open: rows.filter((r) => r.status !== 'MADE_UP').length,
      },
    });
  }),
);
