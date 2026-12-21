import { prisma } from './db.js';
import type { Prisma } from '../generated/prisma/client.js';

type Db = typeof prisma | Prisma.TransactionClient;

export interface LineProgress {
  /** Units counted in at our main warehouse (sum of GRNs). */
  received: number;
  /** Units the vendor has dispatched that have not been GRN'd yet. */
  inTransit: number;
  /** Every unit the vendor has ever dispatched, received or not (short receipts included). */
  dispatched: number;
}

/** How far each PO line (allocation) has got: received at our warehouse, and on the way. */
export async function progressOf(allocationIds: string[], db: Db = prisma): Promise<Map<string, LineProgress>> {
  const out = new Map<string, LineProgress>(allocationIds.map((id) => [id, { received: 0, inTransit: 0, dispatched: 0 }]));
  if (!allocationIds.length) return out;
  const [grns, transit, sent] = await Promise.all([
    db.grnLine.groupBy({ by: ['allocationId'], where: { allocationId: { in: allocationIds } }, _sum: { receivedQty: true } }),
    db.dispatchLine.groupBy({ by: ['allocationId'], where: { allocationId: { in: allocationIds }, dispatch: { status: 'IN_TRANSIT' } }, _sum: { qty: true } }),
    db.dispatchLine.groupBy({ by: ['allocationId'], where: { allocationId: { in: allocationIds } }, _sum: { qty: true } }),
  ]);
  for (const g of grns) out.get(g.allocationId)!.received = g._sum.receivedQty ?? 0;
  for (const t of transit) out.get(t.allocationId)!.inTransit = t._sum.qty ?? 0;
  for (const t of sent) out.get(t.allocationId)!.dispatched = t._sum.qty ?? 0;
  return out;
}

/** Ordered minus received: what the vendor still owes us on a line. Short GRNs put the missing units back here. */
export const outstandingOf = (qty: number, p: LineProgress) => Math.max(qty - p.received, 0);

/** Units that came in under count at GRN (short or damaged), over every GRN. They went back to outstanding then; a later dispatch may have made them up since. */
export const shortOf = (p: LineProgress) => Math.max(p.dispatched - p.inTransit - p.received, 0);

/** What the vendor can still put on a new dispatch: not received and not already on the way. */
export const dispatchableOf = (qty: number, p: LineProgress) => Math.max(qty - p.received - p.inTransit, 0);

/**
 * Units at each stage of a sales order, from Coco Blue's order to our warehouse. Each stage counts units that have
 * reached at least that point, so the numbers only go down left to right.
 */
export interface Funnel {
  ordered: number;
  /** Given a vendor on the sales order. */
  allocated: number;
  /** On a PO that has been raised to its vendor. */
  raised: number;
  /** On a PO the vendor has accepted. */
  accepted: number;
  /** Sent by the vendor (capped at the PO quantity). */
  dispatched: number;
  /** Counted in at our main warehouse (GRN). */
  received: number;
  /** Of the dispatched units, those still on the way. */
  inTransit: number;
}

export interface PoProgress {
  units: number;
  dispatched: number;
  received: number;
  inTransit: number;
  outstanding: number;
}

const ACCEPTED_OR_LATER = new Set(['ACCEPTED', 'PART_RECEIVED', 'RECEIVED']);

/** The funnel for each sales order, plus the progress of each of its vendor POs (keyed by vendor PO id). */
export async function funnelOf(salesOrderIds: string[]) {
  const funnels = new Map<string, Funnel>(salesOrderIds.map((id) => [id, { ordered: 0, allocated: 0, raised: 0, accepted: 0, dispatched: 0, received: 0, inTransit: 0 }]));
  const pos = new Map<string, PoProgress>();
  if (!salesOrderIds.length) return { funnels, pos };
  const [lines, allocations, vendorPos] = await Promise.all([
    prisma.purchaseOrderLine.groupBy({ by: ['poId'], where: { poId: { in: salesOrderIds } }, _sum: { qty: true } }),
    prisma.purchaseOrderAllocation.findMany({ where: { line: { poId: { in: salesOrderIds } } }, select: { id: true, qty: true, vendorId: true, line: { select: { poId: true } } } }),
    prisma.vendorPo.findMany({ where: { salesOrderId: { in: salesOrderIds } }, select: { id: true, salesOrderId: true, vendorId: true, status: true } }),
  ]);
  for (const l of lines) funnels.get(l.poId)!.ordered = l._sum.qty ?? 0;
  const poOf = new Map(vendorPos.map((p) => [`${p.salesOrderId}:${p.vendorId}`, p]));
  const progress = await progressOf(allocations.map((a) => a.id));
  for (const a of allocations) {
    const f = funnels.get(a.line.poId)!;
    const p = progress.get(a.id)!;
    const vp = poOf.get(`${a.line.poId}:${a.vendorId}`);
    const received = Math.min(p.received, a.qty);
    const dispatched = Math.min(p.dispatched, a.qty);
    f.allocated += a.qty;
    if (vp && vp.status !== 'DRAFT') f.raised += a.qty;
    if (vp && ACCEPTED_OR_LATER.has(vp.status)) f.accepted += a.qty;
    f.dispatched += dispatched;
    f.received += received;
    f.inTransit += p.inTransit;
    if (vp) {
      const cur = pos.get(vp.id) ?? { units: 0, dispatched: 0, received: 0, inTransit: 0, outstanding: 0 };
      cur.units += a.qty;
      cur.dispatched += dispatched;
      cur.received += received;
      cur.inTransit += p.inTransit;
      cur.outstanding += outstandingOf(a.qty, p);
      pos.set(vp.id, cur);
    }
  }
  return { funnels, pos };
}
