import { prisma } from '../../shared/db.js';

export const ranges = ['7D', '30D', '90D', '1Y'] as const;
type Range = (typeof ranges)[number];

const rangeDays: Record<Range, number> = { '7D': 7, '30D': 30, '90D': 90, '1Y': 365 };
const day = 86_400_000;
const businessDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: 'numeric', day: 'numeric' });
const dayLabel = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const monthLabel = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'short', year: '2-digit' });
const visibleStatuses = ['RAISED', 'ACCEPTED', 'PART_RECEIVED', 'RECEIVED', 'OVERDUE'] as const;

type Status = (typeof visibleStatuses)[number];
const metricKeys = ['orderValue', 'receivedValue', 'orderedUnits', 'receivedUnits'] as const;
type Metric = (typeof metricKeys)[number];
type Totals = Record<Metric, number>;

interface DailyActivity extends Totals {
  date: string;
  unpricedOrderedUnits: number;
  unpricedReceivedUnits: number;
}

interface AnalyticsRows {
  daily: DailyActivity[];
  status: { status: Status; count: number }[];
  skus: { sku: string; name: string | null; ordered: number; received: number }[];
  stock: { listed: number; low: number; out: number; unreported: number };
}

const dateKey = (time: number) => new Date(time).toISOString().slice(0, 10);
const emptyTotals = (): Totals => ({ orderValue: 0, receivedValue: 0, orderedUnits: 0, receivedUnits: 0 });

function nextBucket(start: number, range: Range) {
  if (range === '1Y') {
    const date = new Date(start);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  }
  return start + day * (range === '90D' ? 7 : 1);
}

/** Order activity is dated by raising a vendor PO, and receipt activity by its warehouse GRN. */
export async function vendorAnalytics(vendorId: string, range: Range) {
  const today = businessDate.formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => today.find((entry) => entry.type === type)!.value;
  const end = Date.UTC(Number(part('year')), Number(part('month')) - 1, Number(part('day'))) + day;
  const duration = rangeDays[range] * day;
  const start = end - duration;
  const previousStart = start - duration;

  // PostgreSQL timestamps are stored in UTC. Date boundaries and day labels use the business time zone.
  const [rows] = await prisma.$queryRaw<[AnalyticsRows]>`
    WITH period AS (
      SELECT
        ${dateKey(previousStart)}::date::timestamp AT TIME ZONE 'Asia/Kolkata' AT TIME ZONE 'UTC' AS previous_start,
        ${dateKey(start)}::date::timestamp AT TIME ZONE 'Asia/Kolkata' AT TIME ZONE 'UTC' AS current_start,
        ${dateKey(end)}::date::timestamp AT TIME ZONE 'Asia/Kolkata' AT TIME ZONE 'UTC' AS current_end,
        ${dateKey(end - day)}::date AS today
    ), visible_orders AS (
      SELECT id, "salesOrderId", "raisedAt", status FROM vendor_pos
      WHERE "vendorId" = ${vendorId} AND status <> 'DRAFT'
    ), activity AS (
      SELECT po."raisedAt" AS occurred_at, line.sku, line.title, allocation."whRate" AS rate,
        allocation.qty AS ordered, 0 AS received
      FROM visible_orders po
      JOIN purchase_order_lines line ON line."poId" = po."salesOrderId"
      JOIN purchase_order_allocations allocation ON allocation."lineId" = line.id AND allocation."vendorId" = ${vendorId}
      CROSS JOIN period
      WHERE po."raisedAt" >= previous_start AND po."raisedAt" < current_end

      UNION ALL

      SELECT receipt."receivedAt", line.sku, line.title, allocation."whRate", 0, receipt_line."receivedQty"
      FROM visible_orders po
      JOIN dispatches dispatch ON dispatch."vendorPoId" = po.id
      JOIN grns receipt ON receipt."dispatchId" = dispatch.id
      JOIN grn_lines receipt_line ON receipt_line."grnId" = receipt.id
      JOIN purchase_order_allocations allocation ON allocation.id = receipt_line."allocationId" AND allocation."vendorId" = ${vendorId}
      JOIN purchase_order_lines line ON line.id = allocation."lineId" AND line."poId" = po."salesOrderId"
      CROSS JOIN period
      WHERE receipt."receivedAt" >= previous_start AND receipt."receivedAt" < current_end
    ), daily AS (
      SELECT (occurred_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date AS date,
        COALESCE(SUM(ordered * rate), 0) AS "orderValue",
        COALESCE(SUM(received * rate), 0) AS "receivedValue",
        SUM(ordered) AS "orderedUnits", SUM(received) AS "receivedUnits",
        COALESCE(SUM(ordered) FILTER (WHERE rate IS NULL), 0) AS "unpricedOrderedUnits",
        COALESCE(SUM(received) FILTER (WHERE rate IS NULL), 0) AS "unpricedReceivedUnits"
      FROM activity GROUP BY date
    ), statuses AS (
      SELECT CASE WHEN po.status <> 'RECEIVED' AND EXISTS (
        SELECT 1 FROM purchase_order_lines line
        JOIN purchase_order_allocations allocation ON allocation."lineId" = line.id AND allocation."vendorId" = ${vendorId}
        WHERE line."poId" = sale.id
          AND COALESCE(line."expectedDate", sale."expectedDate") < period.today
          AND allocation.qty > COALESCE((
            SELECT SUM(receipt_line."receivedQty") FROM grn_lines receipt_line
            WHERE receipt_line."allocationId" = allocation.id
          ), 0)
      ) THEN 'OVERDUE' ELSE po.status::text END AS status, COUNT(*) AS count
      FROM visible_orders po
      JOIN purchase_orders sale ON sale.id = po."salesOrderId"
      CROSS JOIN period
      WHERE po."raisedAt" >= current_start AND po."raisedAt" < current_end
      GROUP BY 1
    ), top_skus AS (
      SELECT sku, MAX(title) AS name, SUM(ordered) AS ordered, SUM(received) AS received
      FROM activity CROSS JOIN period WHERE occurred_at >= current_start
      GROUP BY sku HAVING SUM(ordered) + SUM(received) > 0
      ORDER BY received DESC, ordered DESC, sku LIMIT 6
    ), stock AS (
      SELECT COUNT(*) AS listed,
        COUNT(*) FILTER (WHERE "stockReportedAt" IS NOT NULL AND inventory BETWEEN 1 AND 10) AS low,
        COUNT(*) FILTER (WHERE "stockReportedAt" IS NOT NULL AND inventory = 0) AS out,
        COUNT(*) FILTER (WHERE "stockReportedAt" IS NULL) AS unreported
      FROM product_vendors WHERE "vendorId" = ${vendorId}
    )
    SELECT (SELECT COALESCE(jsonb_agg(daily ORDER BY date), '[]') FROM daily) AS daily,
      (SELECT COALESCE(jsonb_agg(statuses), '[]') FROM statuses) AS status,
      (SELECT COALESCE(jsonb_agg(top_skus ORDER BY received DESC, ordered DESC, sku), '[]') FROM top_skus) AS skus,
      to_jsonb(stock) AS stock
    FROM stock
  `;

  const totals = { current: emptyTotals(), previous: emptyTotals() };
  const valuation = { unpricedOrderedUnits: 0, unpricedReceivedUnits: 0 };
  const firstDate = dateKey(start);
  const daily = new Map(rows.daily.map((row) => [row.date, row]));
  for (const row of rows.daily) {
    const period = row.date >= firstDate ? 'current' : 'previous';
    for (const key of metricKeys) totals[period][key] += row[key];
    if (period === 'current') {
      valuation.unpricedOrderedUnits += row.unpricedOrderedUnits;
      valuation.unpricedReceivedUnits += row.unpricedReceivedUnits;
    }
  }

  const trend: (Totals & { date: string; label: string })[] = [];
  for (let time = start; time < end;) {
    const until = Math.min(nextBucket(time, range), end);
    const bucket = emptyTotals();
    for (let date = time; date < until; date += day) {
      const activity = daily.get(dateKey(date));
      if (activity) for (const key of metricKeys) bucket[key] += activity[key];
    }
    trend.push({ date: dateKey(time), label: (range === '1Y' ? monthLabel : dayLabel).format(time), ...bucket });
    time = until;
  }

  const statusCounts = new Map(rows.status.map(({ status, count }) => [status, count]));
  const metric = (key: Metric) => ({ current: totals.current[key], previous: totals.previous[key], trend: trend.map((bucket) => bucket[key]) });
  return {
    range,
    period: { start: dateKey(start), end: dateKey(end - day), previousStart: dateKey(previousStart), previousEnd: dateKey(start - day) },
    metrics: { orderValue: metric('orderValue'), receivedValue: metric('receivedValue'), orderedUnits: metric('orderedUnits'), receivedUnits: metric('receivedUnits') },
    trend,
    status: visibleStatuses.map((status) => ({ status, count: statusCounts.get(status) ?? 0 })),
    skus: rows.skus,
    stock: rows.stock,
    valuation,
  };
}
