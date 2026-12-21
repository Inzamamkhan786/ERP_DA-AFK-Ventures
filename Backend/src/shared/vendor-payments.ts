import { prisma } from './db.js';
type Db = {
  grnLine: typeof prisma.grnLine;
  vendorPayment: typeof prisma.vendorPayment;
};

const money = (n: number) => Math.round(n * 100) / 100;

/** GST on a rupee subtotal. Missing GST % still leaves the payable equal to the subtotal. */
export function withGst(subtotal: number | null, gstPercent: number | null) {
  if (subtotal === null) return { subtotal: null, gst: null, total: null };
  const gst = gstPercent === null ? 0 : money((subtotal * gstPercent) / 100);
  return { subtotal: money(subtotal), gst, total: money(subtotal + gst) };
}

export interface PaymentRow {
  id: string;
  amount: number;
  utr: string;
  paidAt: Date;
  note: string | null;
  createdById: string | null;
}

/** Payable rupees for one GRN: received qty × Wh TP, plus GST from the raised PO snapshot. */
export async function payableOfGrn(grnId: string, gstPercent: number | null, db: Db = prisma) {
  const lines = await db.grnLine.findMany({
    where: { grnId },
    include: { allocation: { select: { whRate: true } } },
  });
  if (!lines.length || lines.some((l) => l.allocation.whRate === null)) {
    return { units: lines.reduce((n, l) => n + l.receivedQty, 0), ...withGst(null, gstPercent) };
  }
  const subtotal = lines.reduce((n, l) => n + l.receivedQty * Number(l.allocation.whRate), 0);
  return { units: lines.reduce((n, l) => n + l.receivedQty, 0), ...withGst(subtotal, gstPercent) };
}

export async function paidOfGrn(grnId: string, db: Db = prisma) {
  const rows = await db.vendorPayment.findMany({ where: { grnId }, select: { amount: true } });
  return money(rows.reduce((n, r) => n + Number(r.amount), 0));
}

export async function paymentsOfGrn(grnId: string, db: Db = prisma): Promise<PaymentRow[]> {
  const rows = await db.vendorPayment.findMany({
    where: { grnId },
    orderBy: { paidAt: 'asc' },
    select: { id: true, amount: true, utr: true, paidAt: true, note: true, createdById: true },
  });
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}
