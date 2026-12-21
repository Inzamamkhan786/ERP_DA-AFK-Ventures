export interface VendorOffer {
  vendorId: string;
  /** Vendor's Wh TP (without GST); lower means more profit for the same AFK TP. */
  whRate: number | null;
  /** Position on the SKU (1-5); used only to keep lists stable after Wh TP, TAT and inventory. */
  position: number;
  /** Promised turnaround in days; lower is preferred when Wh TP ties. Missing TAT ranks last. */
  tatDays: number | null;
  /** Vendor-reported units available for this SKU; higher is preferred when Wh TP and TAT tie. */
  inventory: number;
}

/** Build a ranking offer from an Items vendor link. */
export function offerFromLink(link: {
  vendorId: string;
  whRate: unknown;
  position: number;
  inventory: number;
  vendor: { tatDays: number | null };
}): VendorOffer {
  return {
    vendorId: link.vendorId,
    whRate: link.whRate === null || link.whRate === undefined ? null : Number(link.whRate),
    position: link.position,
    tatDays: link.vendor.tatDays,
    inventory: link.inventory,
  };
}

export interface Allocation {
  vendorId: string;
  qty: number;
  whRate: number | null;
}

export interface VendorPick<T extends VendorOffer = VendorOffer> {
  vendor: T | null;
  /** True when two or more profitable vendors share Wh TP, TAT and inventory. */
  manual: boolean;
  tied: T[];
}

/** (AFK TP - Wh TP) / Wh TP must be positive, before display rounding. A zero cost has no defined percentage. */
export function hasPositiveProfit(afkRate: number | null, whRate: number | null): boolean {
  return afkRate !== null && Number.isFinite(afkRate) && whRate !== null && whRate > 0 && afkRate > whRate;
}

const tatKey = (tatDays: number | null) => (tatDays === null || !Number.isFinite(tatDays) ? Number.POSITIVE_INFINITY : tatDays);

/** Same profit, TAT and inventory: Admin must choose the vendor. */
export function offersTied(a: VendorOffer, b: VendorOffer): boolean {
  return a.whRate === b.whRate && tatKey(a.tatDays) === tatKey(b.tatDays) && a.inventory === b.inventory;
}

/**
 * Highest profit first (lowest Wh TP). Equal Wh TP goes to the shorter TAT, then the larger inventory.
 * Position only keeps the list stable; it never decides a winner.
 */
export function rankOffers<T extends VendorOffer>(offers: T[]): T[] {
  return [...offers].sort((a, b) =>
    (a.whRate ?? Infinity) - (b.whRate ?? Infinity)
    || tatKey(a.tatDays) - tatKey(b.tatDays)
    || b.inventory - a.inventory
    || a.position - b.position,
  );
}

/** Best profitable vendor, or a manual tie when Wh TP, TAT and inventory all match. */
export function pickVendor<T extends VendorOffer>(offers: T[], afkRate: number | null): VendorPick<T> {
  const profitable = rankOffers(offers).filter((offer) => hasPositiveProfit(afkRate, offer.whRate));
  const best = profitable[0];
  if (!best) return { vendor: null, manual: false, tied: [] };
  const tied = profitable.filter((offer) => offersTied(offer, best));
  if (tied.length > 1) return { vendor: null, manual: true, tied };
  return { vendor: best, manual: false, tied: [best] };
}

/** Propose the full requested quantity to the winning vendor. A full tie stays unassigned for Admin. */
export function allocate(qty: number, offers: VendorOffer[], afkRate: number | null): { allocations: Allocation[]; shortfall: number; manual: boolean } {
  const pick = pickVendor(offers, afkRate);
  if (!pick.vendor || qty <= 0) return { allocations: [], shortfall: qty, manual: pick.manual };
  return { allocations: [{ vendorId: pick.vendor.vendorId, qty, whRate: pick.vendor.whRate }], shortfall: 0, manual: false };
}
