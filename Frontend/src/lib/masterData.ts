export const marketplaceList = { field: 'marketplace', title: 'Marketplaces', label: 'Marketplace', path: '/marketplaces', hint: 'Choose where items are sold. Amazon items require an ASIN.' } as const;

export const sharedLists = [
  { field: 'category', title: 'Categories', label: 'Category', path: '/categories', hint: 'Group items and vendors by what they supply.' },
  marketplaceList,
] as const;

export const itemDetails = [
  { field: 'brand', title: 'Brands', label: 'Brand', path: '/item-options/brands', hint: 'Choose the brand shown on an item.' },
  { field: 'fabric', title: 'Fabrics', label: 'Fabric', path: '/item-options/fabrics', hint: 'Record the main material of an item.' },
  { field: 'colour', title: 'Colours', label: 'Colour', path: '/item-options/colours', hint: 'Distinguish colour variants of the same design.' },
  { field: 'size', title: 'Sizes', label: 'Size', path: '/item-options/sizes', hint: 'Identify the size of each SKU.' },
] as const;

export const vendorDetails = [
  { field: 'poChannel', title: 'PO channels', label: 'PO channel', path: '/po-channels', hint: 'Choose how the vendor receives purchase orders.' },
] as const;

export const itemLists = [...sharedLists, ...itemDetails] as const;
export type MasterList = (typeof itemLists)[number] | (typeof vendorDetails)[number];
