import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { paidOfGrn, payableOfGrn, paymentsOfGrn, withGst } from '../../shared/vendor-payments.js';

export const paymentsRouter = Router();

// staff (except warehouse: they never see prices) and the vendor who is owed the money
paymentsRouter.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS', 'VENDOR'));

async function vendorIdOf(req: Request) {
  if (req.user!.role !== 'VENDOR') return null;
  const me = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { vendorId: true } });
  if (!me?.vendorId) throw forbidden('This account is not linked to a vendor');
  return me.vendorId;
}

/** Calendar day in India, used to decide whether unpaid GRN money is overdue. */
const istDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const dateKey = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const isPastDue = (expected: Date | null) => {
  const key = dateKey(expected);
  return !!key && key < istDay();
};

interface VendorDetails {
  gstPercent: number | null;
}

const gstOf = (po: { vendorSnapshot: unknown; vendor: { gstPercent: unknown } }) => {
  const snap = po.vendorSnapshot as Partial<VendorDetails> | null;
  if (snap && 'gstPercent' in snap) return snap.gstPercent ?? null;
  return po.vendor.gstPercent === null || po.vendor.gstPercent === undefined ? null : Number(po.vendor.gstPercent);
};

const money = (n: number) => Math.round(n * 100) / 100;

type PayStatus = 'WAITING_GRN' | 'DUE' | 'PART_PAID' | 'PAID';

function statusOf(payable: number | null, paid: number, grnDone: boolean): PayStatus {
  if (!grnDone) return 'WAITING_GRN';
  if (payable === null) return 'DUE';
  if (paid <= 0) return 'DUE';
  if (paid + 0.009 < payable) return 'PART_PAID';
  return 'PAID';
}

const mapDispatch = (
  d: {
    id: string;
    number: string;
    dispatchedAt: Date;
    vendorPo: { id: string; number: string; vendorSnapshot: unknown; vendor: { id: string; name: string; gstPercent: unknown }; salesOrder: { id: string; poNo: string; expectedDate: Date | null } };
    lines: { qty: number; allocation: { whRate: unknown } }[];
    grn: { id: string; number: string; receivedAt: Date; lines: { receivedQty: number; allocation: { whRate: unknown } }[]; payments: { id: string; amount: unknown; utr: string; paidAt: Date; note: string | null }[] } | null;
  },
) => {
  const gstPercent = gstOf(d.vendorPo);
  const sentSub = d.lines.every((l) => l.allocation.whRate !== null)
    ? d.lines.reduce((n, l) => n + l.qty * Number(l.allocation.whRate), 0)
    : null;
  const claim = withGst(sentSub, gstPercent);
  let payable = { units: 0, subtotal: null as number | null, gst: null as number | null, total: null as number | null };
  let paid = 0;
  if (d.grn) {
    const known = d.grn.lines.every((l) => l.allocation.whRate !== null);
    const sub = known ? d.grn.lines.reduce((n, l) => n + l.receivedQty * Number(l.allocation.whRate), 0) : null;
    payable = { units: d.grn.lines.reduce((n, l) => n + l.receivedQty, 0), ...withGst(sub, gstPercent) };
    paid = money(d.grn.payments.reduce((n, p) => n + Number(p.amount), 0));
  }
  const due = payable.total === null ? null : money(Math.max(0, payable.total - paid));
  const late = isPastDue(d.vendorPo.salesOrder.expectedDate);
  return {
    id: d.id,
    number: d.number,
    dispatchedAt: d.dispatchedAt,
    unitsSent: d.lines.reduce((n, l) => n + l.qty, 0),
    claim: claim.total,
    purchaseOrder: { id: d.vendorPo.id, number: d.vendorPo.number },
    vendor: { id: d.vendorPo.vendor.id, name: d.vendorPo.vendor.name },
    salesOrder: { id: d.vendorPo.salesOrder.id, poNo: d.vendorPo.salesOrder.poNo, expectedDate: d.vendorPo.salesOrder.expectedDate },
    gstPercent,
    grn: d.grn && { id: d.grn.id, number: d.grn.number, receivedAt: d.grn.receivedAt, units: payable.units },
    payable: payable.total,
    payableSubtotal: payable.subtotal,
    payableGst: payable.gst,
    paid,
    due,
    outstanding: due === null ? null : late ? 0 : due,
    overdue: due === null ? null : late ? due : 0,
    upcoming: due,
    status: statusOf(payable.total, paid, !!d.grn),
    payments: (d.grn?.payments ?? []).map((p) => ({
      id: p.id,
      amount: Number(p.amount),
      utr: p.utr,
      paidAt: p.paidAt,
      note: p.note,
    })),
  };
};

const sum = (xs: (number | null)[]) => (xs.some((x) => x === null) ? null : money(xs.reduce<number>((n, x) => n + (x ?? 0), 0)));

/** Sales orders with their vendor POs. Unpaid GRN money is outstanding until the SO expected date, then overdue. */
paymentsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const vendorId = await vendorIdOf(req);
    const pos = await prisma.vendorPo.findMany({
      where: { status: { not: 'DRAFT' }, ...(vendorId ? { vendorId } : {}) },
      orderBy: { seq: 'desc' },
      include: {
        vendor: { select: { id: true, name: true, gstPercent: true } },
        salesOrder: { select: { id: true, poNo: true, expectedDate: true } },
        dispatches: {
          orderBy: { seq: 'desc' },
          include: {
            lines: { select: { qty: true, allocation: { select: { whRate: true } } } },
            grn: { include: { lines: { include: { allocation: { select: { whRate: true } } } }, payments: { orderBy: { paidAt: 'asc' } } } },
          },
        },
      },
    });

    const purchaseOrders = pos.map((po) => {
      const shipments = po.dispatches.map((d) => mapDispatch({ ...d, vendorPo: po }));
      const grnRows = shipments.filter((s) => s.grn);
      const paid = money(grnRows.reduce((n, s) => n + s.paid, 0));
      const unpaid = sum(grnRows.map((s) => s.due));
      const late = isPastDue(po.salesOrder.expectedDate);
      return {
        id: po.id,
        number: po.number,
        status: po.status,
        vendor: { id: po.vendor.id, name: po.vendor.name },
        salesOrder: po.salesOrder,
        paid,
        unpaid,
        outstanding: unpaid === null ? null : late ? 0 : unpaid,
        overdue: unpaid === null ? null : late ? unpaid : 0,
        upcoming: unpaid,
        shipments,
      };
    });

    const soMap = new Map<string, { id: string; poNo: string; expectedDate: Date | null; purchaseOrders: typeof purchaseOrders }>();
    for (const po of purchaseOrders) {
      const cur = soMap.get(po.salesOrder.id) ?? { id: po.salesOrder.id, poNo: po.salesOrder.poNo, expectedDate: po.salesOrder.expectedDate, purchaseOrders: [] };
      cur.purchaseOrders.push(po);
      soMap.set(po.salesOrder.id, cur);
    }
    const salesOrders = [...soMap.values()].map((so) => ({
      ...so,
      paid: money(so.purchaseOrders.reduce((n, p) => n + p.paid, 0)),
      outstanding: sum(so.purchaseOrders.map((p) => p.outstanding)),
      overdue: sum(so.purchaseOrders.map((p) => p.overdue)),
      upcoming: sum(so.purchaseOrders.map((p) => p.upcoming)),
    }));

    res.json({
      canPay: req.user!.role === 'ADMIN' || req.user!.role === 'ACCOUNTS',
      totals: {
        paid: money(purchaseOrders.reduce((n, p) => n + p.paid, 0)),
        outstanding: sum(purchaseOrders.map((p) => p.outstanding)),
        overdue: sum(purchaseOrders.map((p) => p.overdue)),
        upcoming: sum(purchaseOrders.map((p) => p.upcoming)),
      },
      salesOrders,
      purchaseOrders,
    });
  }),
);

const paySchema = z.object({
  grnId: z.string().uuid(),
  amount: z.number().positive(),
  utr: z.string().trim().min(4).max(40),
  paidAt: z.string().datetime().optional(),
  note: z.string().trim().max(200).nullish().transform((v) => v || null),
});

/** Record one bank transfer against a GRN. Partial amounts are allowed until the GRN is fully paid. */
paymentsRouter.post(
  '/',
  requireRole('ADMIN', 'ACCOUNTS'),
  validate(paySchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof paySchema>;
    const utr = body.utr.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9/-]+$/.test(utr)) throw badRequest('UTR can only contain letters, numbers, hyphens and slashes');

    const paidAt = body.paidAt ? new Date(body.paidAt) : new Date();
    if (Number.isNaN(paidAt.getTime())) throw badRequest('Enter a valid payment date');

    const created = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM grns WHERE id = ${body.grnId} FOR UPDATE`;
      const grn = await tx.grn.findUnique({
        where: { id: body.grnId },
        include: { dispatch: { include: { vendorPo: { include: { vendor: { select: { gstPercent: true } } } } } } },
      });
      if (!grn) throw notFound('GRN not found. Payment can only be recorded after goods are received.');
      const gstPercent = gstOf(grn.dispatch.vendorPo);
      const payable = await payableOfGrn(grn.id, gstPercent, tx);
      if (payable.total === null) throw conflict('This GRN cannot be paid yet because a Wh TP rate is missing');
      const already = await paidOfGrn(grn.id, tx);
      const left = money(payable.total - already);
      const amount = money(body.amount);
      if (left <= 0) throw conflict('This GRN has already been paid in full');
      if (amount > left + 0.009) throw badRequest(`Only ₹${left.toFixed(2)} is still due on this GRN`);
      return tx.vendorPayment.create({
        data: {
          vendorPoId: grn.dispatch.vendorPoId,
          grnId: grn.id,
          amount,
          utr,
          paidAt,
          note: body.note,
          createdById: req.user!.id,
        },
      });
    });

    const payments = await paymentsOfGrn(body.grnId);
    res.status(201).json({ id: created.id, payments });
  }),
);
