
/** Today in India as yyyy-mm-dd, taken when the page loads. */
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** The expected date minus the vendor's TAT: the last day the PO can be raised and still arrive on time. */
export function raiseByOf(expectedDate: string | null | undefined, tatDays: number | null | undefined) {
  if (!expectedDate || tatDays == null) return null;
  const d = new Date(`${expectedDate.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - tatDays);
  return d.toISOString().slice(0, 10);
}

export type TatTone = 'green' | 'yellow' | 'red' | 'idle';

/**
 * How close a deadline is. Green while more than 2 days are left, yellow with 2 days or less (today included),
 * red once the date has passed. Only a deadline still being worked towards (`active`) is coloured; otherwise just the date shows.
 */
export function tatAlert(due: string | null, active: boolean): { tone: TatTone; text: string } | null {
  if (!due) return null;
  // day and month only, to keep the pill narrow in tables ("15 Oct")
  const date = new Date(`${due}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  if (!active) return { tone: 'idle', text: date };
  const left = Math.round((Date.parse(due) - Date.parse(TODAY)) / 86_400_000);
  if (left < 0) return { tone: 'red', text: `${date} · ${-left} ${left === -1 ? 'day' : 'days'} late` };
  if (left === 0) return { tone: 'yellow', text: `${date} · today` };
  return { tone: left <= 2 ? 'yellow' : 'green', text: `${date} · ${left} ${left === 1 ? 'day' : 'days'} left` };
}

/**
 * A PO's TAT deadline: expected delivery minus the vendor's TAT, the same date at every status. It is coloured while the
 * PO is a draft and, once raised, until the vendor has dispatched everything; after that only the date is shown.
 */
export function poDeadline(po: { status: string; expectedDate: string | null | undefined; tatDays: number | null | undefined; leftToSend: number }) {
  const date = raiseByOf(po.expectedDate, po.tatDays);
  return { date, alert: tatAlert(date, po.status === 'DRAFT' || po.leftToSend > 0) };
}
