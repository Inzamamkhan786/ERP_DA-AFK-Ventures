import { useAuth } from '../auth/AuthContext';

export type PoStatusValue = 'DRAFT' | 'RAISED' | 'ACCEPTED' | 'PART_RECEIVED' | 'RECEIVED';

const LOOK: Record<PoStatusValue, { label: string; className: string }> = {
  DRAFT: { label: 'Draft', className: 'po-pill po-pill-draft' },
  RAISED: { label: 'Raised', className: 'po-pill po-pill-raised' },
  ACCEPTED: { label: 'Accepted', className: 'po-pill po-pill-raised' },
  PART_RECEIVED: { label: 'Partially received', className: 'po-pill po-pill-draft' },
  RECEIVED: { label: 'Received', className: 'po-pill po-pill-accepted' },
};

/** POs the vendor has accepted and still owes goods on: their open orders. */
export const isOpenPo = (status: PoStatusValue) => status === 'ACCEPTED' || status === 'PART_RECEIVED';

export type DispatchStatusValue = 'IN_TRANSIT' | 'RECEIVED';

/** A dispatch is In transit until the warehouse GRNs it. */
export function DispatchStatus({ status, large }: { status: DispatchStatusValue; large?: boolean }) {
  // vendors and the warehouse know a counted-in shipment by its GRN
  const role = useAuth().user?.role;
  const done = role === 'VENDOR' || role === 'WAREHOUSE' ? 'GRN done' : 'Received';
  const className = status === 'RECEIVED' ? 'po-pill po-pill-accepted' : 'po-pill po-pill-raised';
  return <span className={large ? `${className} po-pill-lg` : className}>{status === 'RECEIVED' ? done : 'In transit'}</span>;
}

/** Where a purchase order stands: Draft (needs raising), Raised to the vendor, Accepted by them, then Partially received / Received at our warehouse. `large` is for the page heading. */
export function PoStatus({ status, large }: { status: PoStatusValue; large?: boolean }) {
  const { label, className } = LOOK[status];
  return <span className={large ? `${className} po-pill-lg` : className}>{label}</span>;
}

export type SalesOrderStatusValue = 'UNCONFIRMED' | 'CONFIRMED';

/** Whether a sales order is still waiting to be confirmed, or confirmed (its purchase orders are made). */
export function SoStatus({ status, large }: { status: SalesOrderStatusValue; large?: boolean }) {
  const confirmed = status === 'CONFIRMED';
  const className = confirmed ? 'po-pill po-pill-accepted' : 'po-pill po-pill-draft';
  return <span className={large ? `${className} po-pill-lg` : className}>{confirmed ? 'Confirmed' : 'Not confirmed'}</span>;
}
