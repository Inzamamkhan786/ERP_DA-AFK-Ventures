import { badRequest, HttpError } from '../../shared/errors.js';
import { num, parseSheet, pick, sheetRowNumber } from '../../shared/sheet.js';

const asinHeaders = ['merchant suggested asin', 'asin'];
export const MAX_VENDORS = 5;
export const attributes = ['marketplace', 'category', 'brand', 'fabric', 'colour', 'size'] as const;
export type Attributes = Partial<Record<typeof attributes[number], string | null | undefined>>;

/** Drop the last SKU segment to derive the master SKU, e.g. 2Tone-Kurtis-L becomes 2Tone-Kurtis. */
export function masterSkuOf(sku: string) {
  const i = sku.lastIndexOf('-');
  return i > 0 ? sku.slice(0, i) : sku;
}

type OptionalText = string | null | undefined;
const isAmazon = (name: OptionalText) => /^amazon(?:$|[.\s])/i.test(name?.trim() ?? '');

/** An explicit item marketplace overrides the vendor defaults, including on older SKUs. */
export function missingAmazonAsin(asin: OptionalText, marketplace: OptionalText, vendorMarketplaces: OptionalText[]) {
  if (asin?.trim()) return false;
  return marketplace?.trim() ? isAmazon(marketplace) : vendorMarketplaces.some(isAmazon);
}

/**
 * Amazon-only ops: blank cells and mistyped labels such as "Amazon Vendor" are stored as Amazon.
 * Any other marketplace name is left as typed so Master data can still reject unknown values.
 */
export function defaultMarketplace(value: OptionalText) {
  const text = value?.trim() ?? '';
  if (!text || /^amazon\b/i.test(text)) return 'Amazon';
  return text;
}

export interface SkippedSkuRow {
  rowNumber: number;
  sku: string | null;
  reason: string;
}

/** ASIN validation happens after repeated rows, saved items and vendor links are resolved. */
export async function parseSkuSheet(buffer: Buffer, fileName: string) {
  // ExcelJS otherwise converts whitespace to 0 and drops leading zeros from numeric identifiers.
  const rows = await parseSheet(buffer, fileName, { map: (value: string) => value });
  const first = rows[0];
  if (!first) throw badRequest('Nothing imported. Add SKU rows below the header.');
  const skuHeaders = ['item sku', 'vendor sku', 'sku', 'external id'];
  if (!skuHeaders.some((header) => Object.hasOwn(first, header))) {
    throw badRequest('Nothing imported. Add an Item SKU column and enter a SKU for every item.');
  }

  const items = [];
  const skippedRows: SkippedSkuRow[] = [];
  for (const row of rows) {
    const rowNumber = row[sheetRowNumber];
    const sku = pick(row, ...skuHeaders);
    if (!sku) {
      skippedRows.push({ rowNumber, sku: null, reason: 'Missing SKU.' });
      continue;
    }
    // Omit blank values from the upsert so Excel cannot clear a stored ASIN.
    items.push({ sku, asin: pick(row, ...asinHeaders) || undefined, row, rowNumber });
  }
  return { items, skippedRows };
}

type ItemData = Attributes & {
  asin?: string;
  styleId?: string;
  masterSku: string;
  name?: string | null;
  mrp?: number | null;
  afkRate?: number | null;
};

interface SkuGroup {
  sku: string;
  rowNumbers: number[];
  data: ItemData;
  rates: Map<string, number>;
  unknownVendors: Set<string>;
  missingRates: Set<string>;
}

/** Only merge a row after all its fields and offers pass validation. */
export async function groupSkuRows(
  sheet: Awaited<ReturnType<typeof parseSkuSheet>>,
  vendorIds: Map<string, string>,
  resolve: (fields: Attributes, sku: string) => void | Promise<void>,
) {
  const groups = new Map<string, SkuGroup>();
  const skippedRows = [...sheet.skippedRows];
  for (const { sku, asin, row, rowNumber } of sheet.items) {
    try {
      const price = (...headers: string[]) => {
        if (!headers.some((header) => Object.hasOwn(row, header))) return undefined;
        const raw = pick(row, ...headers);
        if (!raw) return null;
        const value = num(raw);
        if (!Number.isFinite(value) || value < 0 || value > 9_999_999_999.99) {
          throw badRequest(`Invalid ${headers[0]!.toUpperCase()}. Enter a non-negative price within the allowed range.`);
        }
        return value;
      };
      const data: ItemData = {
        ...(asin ? { asin } : {}),
        styleId: pick(row, 'style id', 'styleid', 'style') || undefined,
        masterSku: masterSkuOf(sku),
        name: 'item name' in row || 'title' in row ? pick(row, 'item name', 'title') || null : undefined,
        mrp: price('mrp'),
        afkRate: price('afk tp (without gst)', 'afk tp'),
      };
      for (const field of attributes) {
        const value = field === 'colour' ? pick(row, 'colour', 'color') : pick(row, field);
        if (value) data[field] = value;
      }
      // always set a marketplace: blank / "Amazon Vendor" → Amazon
      data.marketplace = defaultMarketplace(data.marketplace);
      await resolve(data, sku);

      const key = sku.toLowerCase();
      const group: SkuGroup = groups.get(key) ?? {
        sku, rowNumbers: [], data, rates: new Map(), unknownVendors: new Set(), missingRates: new Set(),
      };
      for (const field of ['asin', 'marketplace'] as const) {
        if (data[field] && group.data[field] && data[field] !== group.data[field]) {
          throw badRequest(`Conflicting ${field === 'asin' ? 'ASIN' : 'marketplace'} for this SKU. Check the repeated rows.`);
        }
      }

      // Stage changes separately so a bad repeated row cannot change an earlier valid offer.
      const rates = new Map(group.rates);
      const unknown: string[] = [];
      const missing: string[] = [];
      for (let n = 1; n <= MAX_VENDORS; n++) {
        const name = pick(row, `vendor ${n}`, ...(n === 1 ? ['wh name', 'vendor', 'vendor name'] : []));
        if (!name) continue;
        // Keys are already normalised by the importer (spaces, &, punctuation ignored)
        const vendorId = vendorIds.get(name.trim().toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ''))
          ?? vendorIds.get(name.toLowerCase());
        if (!vendorId) {
          unknown.push(name);
          continue;
        }
        const tp = price(`tp ${n}`, `wh tp ${n}`, `vendor ${n} tp`, ...(n === 1 ? ['wh tp (without gst)'] : []));
        if (tp == null) missing.push(`${sku} (${name})`);
        else rates.set(vendorId, tp);
      }
      if (rates.size > MAX_VENDORS) throw badRequest(`A SKU can have up to ${MAX_VENDORS} vendors.`);

      if (asin) group.data.asin = asin;
      if (data.marketplace) group.data.marketplace = data.marketplace;
      group.rowNumbers.push(rowNumber);
      group.rates = rates;
      unknown.forEach((name) => group.unknownVendors.add(name));
      missing.forEach((entry) => group.missingRates.add(entry));
      groups.set(key, group);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 400) throw error;
      skippedRows.push({ rowNumber, sku, reason: error.message });
    }
  }
  return { groups, skippedRows };
}
