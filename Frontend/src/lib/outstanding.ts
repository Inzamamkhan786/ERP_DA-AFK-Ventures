import type { Funnel } from './types';

const STAGES = [
  ['allocated', 'No vendor assigned', 'Units on open sales orders that have yet to be assigned to a vendor.'],
  ['raised', 'PO not raised', 'A vendor is assigned, but a purchase order has yet to be raised for these units.'],
  ['accepted', 'Awaiting acceptance', 'The purchase order has been raised and is waiting for the vendor to accept it.'],
  ['dispatched', 'Awaiting dispatch', 'The vendor accepted the purchase order and has yet to ship these units.'],
  ['received', 'Dispatched, not received', 'The vendor shipped these units, but the warehouse has yet to record them as received. The in-transit count is part of this total.'],
] as const;

export type StageKey = typeof STAGES[number][0];

/** Splits the units still to be received by the stage they are waiting at. The stages always add up to the total. */
export function outstandingByStage(data: Funnel) {
  const outstanding = Math.max(0, data.ordered - data.received);
  let remaining = outstanding;
  const stages = STAGES.map(([key, label, description]) => {
    // Constrain the cumulative stage counts so each outstanding unit belongs to one stage.
    const next = Math.max(0, Math.min(remaining, data[key] - data.received));
    const units = remaining - next;
    remaining = next;
    return { key, label, description, units };
  });
  return { outstanding, stages };
}
