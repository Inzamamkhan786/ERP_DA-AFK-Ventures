export type Role = 'ADMIN' | 'SALES' | 'PURCHASE' | 'WAREHOUSE' | 'ACCOUNTS' | 'VENDOR';

export const ROLES: Role[] = ['ADMIN', 'SALES', 'PURCHASE', 'WAREHOUSE', 'ACCOUNTS', 'VENDOR'];

export interface User {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  role: Role;
  vendorId: string | null;
  isActive: boolean;
  createdAt: string;
  /** Admin only: sidebar pages they chose to hide (keys from lib/nav). */
  hiddenNav?: string[];
}

export interface LookupItem {
  id: string;
  name: string;
  isActive: boolean;
  _count?: { vendors?: number; products?: number };
}

export interface Vendor {
  id: string;
  name: string;
  warehouseName: string | null;
  address: string | null;
  phone: string | null;
  gstin: string | null;
  gstPercent: string | null;
  /** Turnaround time in days the vendor promised. */
  tatDays: number | null;
  categoryId: string | null;
  marketplaceId: string | null;
  poChannelId: string | null;
  category: LookupItem | null;
  marketplace: LookupItem | null;
  poChannel: LookupItem | null;
  isActive: boolean;
  _count?: { productLinks: number };
}

export interface Product {
  id: string;
  sku: string;
  _count: { orderLines: number; allocations: number };
  asin: string | null;
  marketplace: string | null;
  styleId: string | null;
  masterSku: string | null;
  name: string | null;
  category: string | null;
  brand: string | null;
  colour: string | null;
  size: string | null;
  fabric: string | null;
  unit: string | null;
  mrp: string | null;
  vendors: { position: number; whRate: string | null; vendor: { id: string; name: string; isActive: boolean } }[];
  afkRate: string | null;
  /** Free units at DA AFK main warehouse (GRN in, Cocoblue segregation out). */
  warehouseQty?: number;
}

export interface PoSummary {
  id: string;
  poNo: string;
  status: 'UNCONFIRMED' | 'CONFIRMED';
  confirmedAt: string | null;
  fileName: string;
  expectedDate: string | null;
  createdAt: string;
  lineCount: number;
  totalQty: number;
  totalAmount: number;
  shortLines: number;
  unmatchedLines: number;
  funnel: Funnel;
}

/** Units at each stage of a sales order; see components/Funnel. */
export interface Funnel {
  ordered: number;
  allocated: number;
  raised: number;
  accepted: number;
  dispatched: number;
  received: number;
  inTransit: number;
}

export interface PoAllocation {
  id: string;
  qty: number;
  whRate: string | null;
  vendor: { id: string; name: string; warehouseName: string | null };
}

export interface PoLine {
  id: string;
  sku: string;
  asin: string | null;
  title: string | null;
  qty: number;
  unitCost: string;
  /** Current item selling rate for vendor selection, independent of the order's unit cost. */
  afkRate: number | null;
  /** Units already taken from AFK warehouse for this Cocoblue line. */
  warehouseReservedQty: number;
  /** Current free AFK warehouse stock for this SKU (not including this line's reserve). */
  warehouseQty?: number;
  productId: string | null;
  hsn: string | null;
  externalIdType: string | null;
  modelNumber: string | null;
  windowType: string | null;
  expectedDate: string | null;
  asnQty: number | null;
  acceptedQty: number | null;
  receivedQty: number | null;
  outstandingQty: number | null;
  allocations: PoAllocation[];
  /** Every active vendor that supplies this SKU, cheapest first. */
  options?: PoVendorOption[];
  /** True when remaining vendors share Wh TP, TAT and inventory, so Admin must pick. */
  needsVendorPick?: boolean;
}

export interface PoVendorOption {
  vendorId: string;
  eligible: boolean;
  name: string;
  warehouseName: string | null;
  whRate: number | null;
  position: number;
  tatDays?: number | null;
  inventory?: number;
}

export interface ItemUpload {
  id: string;
  fileName: string;
  isManual: boolean;
  created: number;
  updated: number;
  skipped: number;
  createdAt: string;
  createdBy: { name: string } | null;
  _count?: { items: number };
}

/** Sales order screens name a vendor by its warehouse (where the goods come from), falling back to the vendor name. */
export const warehouseLabel = (v: { name: string; warehouseName?: string | null }) => v.warehouseName || v.name;
