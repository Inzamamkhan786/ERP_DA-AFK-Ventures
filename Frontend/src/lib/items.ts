/** Same rule as the server: drop the last "-segment" of the item SKU. */
export const masterSkuOf = (sku: string) => {
  const i = sku.lastIndexOf('-');
  return i > 0 ? sku.slice(0, i) : sku;
};

/** AFK TP - Wh TP, and that as a % of Wh TP. Null until both rates are known. */
export function profitOf(wh: string | number | null, afk: string | number | null) {
  if (wh === null || afk === null || wh === '' || afk === '') return null;
  const w = Number(wh);
  const a = Number(afk);
  if (Number.isNaN(w) || Number.isNaN(a)) return null;
  return { amount: a - w, percent: w ? ((a - w) / w) * 100 : null };
}

/** Show the same sign as the allocation rule even when the percentage rounds to zero. */
export function afkProfitPercent(wh: number | null, afk: number | null) {
  if (wh == null || wh <= 0) return '—';
  const percent = profitOf(wh, afk)?.percent;
  if (percent == null) return '—';
  if (percent > 0 && percent < 0.01) return '<0.01%';
  if (percent < 0 && percent > -0.01) return '−<0.01%';
  return `${percent.toFixed(2)}%`;
}

export const rupees = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
