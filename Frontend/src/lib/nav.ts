/** The staff sidebar's pages, in order. `key` is what an admin's hidden-pages preference stores. */
export const STAFF_NAV = [
  { key: 'overview', to: '/', label: 'Overview', group: 'Workspace', icon: 'home' },
  { key: 'items', to: '/items', label: 'Items', group: 'Operations', icon: 'items' },
  { key: 'master-skus', to: '/master-skus', label: 'Master SKUs', group: 'Operations', icon: 'items' },
  { key: 'sales-orders', to: '/sales-orders', label: 'Sales orders', group: 'Operations', icon: 'orders' },
  { key: 'pre-purchase-orders', to: '/pre-purchase-orders', label: 'Pre Purchase Orders', group: 'Operations', icon: 'ppo' },
  { key: 'purchase-orders', to: '/purchase-orders', label: 'Purchase Orders', group: 'Operations', icon: 'po' },
  { key: 'dispatches', to: '/dispatches', label: 'Inward (GRN)', group: 'Operations', icon: 'truck' },
  { key: 'grn-shortages', to: '/grn-shortages', label: 'GRN shortages', group: 'Operations', icon: 'shortage' },
  { key: 'outwards', to: '/outwards', label: 'Outward (GRN)', group: 'Operations', icon: 'outward' },
  { key: 'warehouse-stock', to: '/warehouse-stock', label: 'Warehouse stock', group: 'Operations', icon: 'items' },
  { key: 'payments', to: '/payments', label: 'Finance', group: 'Operations', icon: 'payments' },
  { key: 'vendors', to: '/vendors', label: 'Vendors', group: 'Directory', icon: 'vendors' },
  // the key stays 'config' so admins' saved sidebar choices still apply
  { key: 'config', to: '/master-data', label: 'Master data', group: 'Directory', icon: 'config' },
] as const;

export type NavKey = (typeof STAFF_NAV)[number]['key'];
