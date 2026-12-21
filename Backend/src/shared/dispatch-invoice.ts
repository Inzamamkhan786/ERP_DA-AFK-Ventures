import { mkdir, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { badRequest } from './errors.js';
import { prisma } from './db.js';

// Project-root folder so invoices are easy to find on this machine: d:\ERP\Dispatch_Invoice
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../Dispatch_Invoice');

const ALLOWED = new Map([
  ['application/pdf', 'pdf'],
  ['image/jpeg', 'jpg'],
  ['image/jpg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

const MAX_BYTES = 10 * 1024 * 1024;

export function invoiceDir() {
  return ROOT;
}

export function invoicePath(storedName: string) {
  return path.join(ROOT, storedName);
}

/** Keep a short, safe original name for display; storage uses dispatch id + extension. */
export function sanitizeInvoiceName(fileName: string) {
  const base = path.basename(fileName).replace(/[^\w.\- ()[\]]+/g, '_').trim();
  return (base || 'invoice').slice(0, 180);
}

export function invoiceExtension(fileName: string, mimeType: string | undefined) {
  const fromMime = mimeType ? ALLOWED.get(mimeType.toLowerCase()) : undefined;
  if (fromMime) return fromMime;
  const ext = path.extname(fileName).toLowerCase().replace('.', '');
  if (ext === 'jpeg') return 'jpg';
  if (['pdf', 'jpg', 'png', 'webp'].includes(ext)) return ext;
  return null;
}

export async function saveDispatchInvoice(dispatchId: string, fileName: string, buffer: Buffer, mimeType?: string) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw badRequest('No invoice file received');
  if (buffer.length > MAX_BYTES) throw badRequest('Invoice file must be 10 MB or smaller');
  const ext = invoiceExtension(fileName, mimeType);
  if (!ext) throw badRequest('Upload a PDF or image invoice (PDF, JPG, PNG or WebP)');
  const original = sanitizeInvoiceName(fileName);
  const stored = `${dispatchId}.${ext}`;
  await mkdir(ROOT, { recursive: true });
  await writeFile(invoicePath(stored), buffer);
  return {
    invoiceFileName: original.endsWith(`.${ext}`) ? original : `${original}.${ext}`,
    invoiceStoredName: stored,
    invoiceMimeType: mimeType && ALLOWED.has(mimeType.toLowerCase()) ? mimeType.toLowerCase() : (
      ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg'
    ),
  };
}

export async function removeDispatchInvoiceFile(storedName: string | null | undefined) {
  if (!storedName) return;
  try {
    await unlink(invoicePath(storedName));
  } catch {
    // missing file is fine — the DB row is the source of truth for "has invoice"
  }
}

const ascii = (value: string) => value
  .replace(/[‘’]/g, "'")
  .replace(/[“”]/g, '"')
  .replace(/[–—]/g, '-')
  .replace(/₹/g, 'Rs.')
  .replace(/[^\x20-\x7E]/g, '?');
const pdfText = (value: string) => ascii(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const money = (value: number) => value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Helvetica character widths in 1/1000 em, so right-aligned amounts line up with the columns.
const WIDTHS: Record<string, number> = {
  ' ': 278, '!': 278, '"': 355, '#': 556, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333, ',': 278, '-': 333, '.': 278, '/': 278,
  ':': 278, ';': 278, '@': 1015, '&amp;': 667,
};
function textWidth(value: string, size: number, bold: boolean) {
  let units = 0;
  for (const char of value) {
    if (WIDTHS[char] !== undefined) units += WIDTHS[char]!;
    else if (char >= '0' && char <= '9') units += 556;
    else if (char >= 'A' && char <= 'Z') units += 'IJ'.includes(char) ? 278 : 'MW'.includes(char) ? 900 : char === 'F' ? 611 : 700;
    else if (char >= 'a' && char <= 'z') units += 'ijl'.includes(char) ? 240 : 'mw'.includes(char) ? 800 : 'ftr'.includes(char) ? 330 : 540;
    else units += 556;
  }
  return (units / 1000) * size * (bold ? 1.04 : 1);
}
const round2 = (value: number) => Math.round(value * 100) / 100;

const PAGE_W = 595;
const PAGE_H = 842;
const LEFT = 28;
const RIGHT = 567;

type Align = 'left' | 'center' | 'right';

class Canvas {
  pages: string[][] = [[]];

  private get page() {
    return this.pages[this.pages.length - 1]!;
  }

  newPage() {
    this.pages.push([]);
  }

  text(value: string, x: number, y: number, options: { size?: number; bold?: boolean; italic?: boolean; align?: Align } = {}) {
    const size = options.size ?? 8;
    const clean = ascii(value);
    const width = textWidth(clean, size, !!options.bold);
    const start = options.align === 'right' ? x - width : options.align === 'center' ? x - width / 2 : x;
    const font = options.bold ? (options.italic ? 'F4' : 'F2') : (options.italic ? 'F3' : 'F1');
    this.page.push(`BT /${font} ${size} Tf ${start.toFixed(2)} ${y.toFixed(2)} Td (${pdfText(clean)}) Tj ET`);
  }

  /** Rupee sign drawn as strokes, because the standard PDF fonts do not include it. */
  rupee(x: number, y: number, size = 9) {
    const w = size * 0.62;
    const top = y + size * 0.72;
    this.line(x, top, x + w, top);
    this.line(x, top - size * 0.2, x + w, top - size * 0.2);
    this.line(x + w * 0.3, top, x + w * 0.3, y + size * 0.38);
    this.line(x + w * 0.3, y + size * 0.38, x + w * 0.72, top - size * 0.2);
    this.line(x + w * 0.22, top - size * 0.4, x + w * 0.9, y);
  }

  line(x1: number, y1: number, x2: number, y2: number) {
    this.page.push(`0.6 w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  }

  rect(x: number, y: number, w: number, h: number) {
    this.page.push(`0.6 w ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
  }

  build() {
    const objects: string[] = [];
    const pageCount = this.pages.length;
    const fontRegular = 3 + pageCount * 2;
    const fontBold = fontRegular + 1;
    const fontItalic = fontRegular + 2;
    const fontBoldItalic = fontRegular + 3;
    objects.push('<< /Type /Catalog /Pages 2 0 R >>');
    const kids = this.pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
    objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`);
    this.pages.forEach((content, i) => {
      const pageId = 3 + i * 2;
      const contentId = pageId + 1;
      const stream = content.join('\n');
      objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R /F3 ${fontItalic} 0 R /F4 ${fontBoldItalic} 0 R >> >> /Contents ${contentId} 0 R >>`);
      objects.push(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    });
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>');
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-BoldOblique /Encoding /WinAnsiEncoding >>');

    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((object, i) => {
      offsets.push(Buffer.byteLength(pdf, 'latin1'));
      pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    });
    const xref = Buffer.byteLength(pdf, 'latin1');
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objects.length; i += 1) pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(pdf, 'latin1');
  }
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function belowThousand(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
  return `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${belowThousand(n % 100)}` : ''}`;
}

function numberWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${numberWords(crore)} Crore`);
  if (lakh) parts.push(`${belowThousand(lakh)} Lakh`);
  if (thousand) parts.push(`${belowThousand(thousand)} Thousand`);
  if (rest) parts.push(belowThousand(rest));
  return parts.join(' ');
}

function amountWords(value: number) {
  const rounded = round2(Math.abs(value));
  const rupees = Math.floor(rounded);
  const paise = Math.round((rounded - rupees) * 100);
  const rupeeWords = numberWords(rupees);
  if (!paise) return `INR ${rupeeWords} Only`;
  return `INR ${rupeeWords} and ${numberWords(paise)} paise Only`;
}

function invoiceDate(date: Date) {
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit', timeZone: 'Asia/Kolkata' }).replace(/ /g, '-');
}

function financialYear(date: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: 'numeric', timeZone: 'Asia/Kolkata' }).formatToParts(date);
  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  const start = month >= 4 ? year : year - 1;
  return `${String(start).slice(-2)}-${String(start + 1).slice(-2)}`;
}

function panFromGstin(gstin: string | null) {
  if (!gstin || gstin.length < 12) return '';
  return gstin.slice(2, 12);
}

function stateFromGstin(gstin: string | null) {
  if (gstin?.startsWith('08')) return 'State Name : Rajasthan, Code : 08';
  if (gstin && gstin.length >= 2) return `State Code : ${gstin.slice(0, 2)}`;
  return '';
}

interface Snapshot {
  name?: string;
  warehouseName?: string | null;
  phone?: string | null;
  gstin?: string | null;
  gstPercent?: number | null;
}

interface ItemLine {
  sku: string;
  size: string;
  style: string;
  description: string;
  hsn: string;
  qty: number;
  rate: number | null;
  unit: string;
}

interface GoodsGroup {
  description: string;
  style: string;
  hsn: string;
  rate: number | null;
  unit: string;
  qty: number;
  amount: number | null;
  sizes: { size: string; qty: number }[];
}

const BUYER = {
  name: 'DA AFK VENTURES PRIVATE LIMITED',
  address: ['Cabin-1, Ground Floor, Plot No. 1-A Kusum Vihar,', 'Vatika Road, Sanganer, JAIPUR'],
  gstin: '08AALCD3054B1ZY',
  state: 'State Name : Rajasthan, Code : 08',
};

function groupGoods(items: ItemLine[]): GoodsGroup[] {
  const groups = new Map<string, GoodsGroup>();
  for (const item of items) {
    const key = `${item.style}|${item.hsn}|${item.rate ?? ''}|${item.description}`;
    const group = groups.get(key) ?? {
      description: item.description,
      style: item.style,
      hsn: item.hsn,
      rate: item.rate,
      unit: item.unit,
      qty: 0,
      amount: item.rate === null ? null : 0,
      sizes: [],
    };
    group.qty += item.qty;
    if (group.amount !== null && item.rate !== null) group.amount = round2(group.amount + item.qty * item.rate);
    else group.amount = null;
    const existing = group.sizes.find((size) => size.size === item.size);
    if (existing) existing.qty += item.qty;
    else group.sizes.push({ size: item.size, qty: item.qty });
    groups.set(key, group);
  }
  const order = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', 'XXXL', '3XL', '4XL', '5XL', 'FREE SIZE', 'FS'];
  const rank = (size: string) => {
    const index = order.indexOf(size.trim().toUpperCase());
    return index === -1 ? order.length : index;
  };
  const result = [...groups.values()];
  for (const group of result) {
    group.sizes.sort((a, b) => rank(a.size) - rank(b.size) || a.size.localeCompare(b.size, undefined, { numeric: true }));
  }
  return result;
}

function goodsDescription(category: string | null, name: string | null, title: string | null, fallback: string) {
  const text = `${name ?? ''} ${title ?? ''}`.toLowerCase();
  const set = /\bset\b/.test(text);
  if (/\bkurti\b/.test(text)) return set ? 'Kurti Set' : 'Kurti';
  if (/\bkurta\b/.test(text)) return set ? 'Kurta Set' : 'Kurta';
  if (/\bsaree\b|\bsari\b/.test(text)) return 'Saree';
  if (/\bdress\b/.test(text)) return 'Dress';
  if (/\bshirt\b/.test(text)) return 'Shirt';
  if (category && category.toLowerCase() !== 'clothing') return category;
  return category || name || title || fallback;
}

const SPLIT = 272;
const COL = {
  desc: 43,
  hsn: 272,
  qty: 316,
  rate: 367,
  per: 409,
  amount: 435,
};

function drawTitle(canvas: Canvas, copyLabel: string) {
  canvas.text('Tax Invoice', PAGE_W / 2, 817, { size: 11, bold: true, align: 'center' });
  canvas.text(copyLabel, 438, 817, { size: 8, italic: true, align: 'center' });
}

function drawGoodsHeader(canvas: Canvas, top: number) {
  canvas.text('Sl', LEFT + 7, top - 11, { size: 7.5, align: 'center' });
  canvas.text('No.', LEFT + 7, top - 20, { size: 7.5, align: 'center' });
  canvas.text('Description of Goods', (COL.desc + COL.hsn) / 2, top - 15, { size: 8, align: 'center' });
  canvas.text('HSN/SAC', (COL.hsn + COL.qty) / 2, top - 15, { size: 8, align: 'center' });
  canvas.text('Quantity', (COL.qty + COL.rate) / 2, top - 15, { size: 8, align: 'center' });
  canvas.text('Rate', (COL.rate + COL.per) / 2, top - 15, { size: 8, align: 'center' });
  canvas.text('per', (COL.per + COL.amount) / 2, top - 15, { size: 8, align: 'center' });
  canvas.text('Amount', (COL.amount + RIGHT) / 2, top - 15, { size: 8, align: 'center' });
  canvas.line(LEFT, top - 25, RIGHT, top - 25);
}

function drawGoodsFrame(canvas: Canvas, top: number, bottom: number, totalBottom: number) {
  canvas.rect(LEFT, totalBottom, RIGHT - LEFT, top - totalBottom);
  for (const x of [COL.desc, COL.hsn, COL.qty, COL.rate, COL.per, COL.amount]) {
    canvas.line(x, bottom, x, top);
  }
  for (const x of [COL.qty, COL.rate, COL.amount]) canvas.line(x, totalBottom, x, bottom);
  canvas.line(LEFT, bottom, RIGHT, bottom);
}

/** Draw one copy of the tax invoice in the vendor invoice layout. */
function drawCopy(canvas: Canvas, copyLabel: string, data: InvoiceData) {
  const top = 812;
  drawTitle(canvas, copyLabel);

  const boxTop = top - 11;
  const split = SPLIT;
  const headerBottom = 552;
  canvas.rect(LEFT, headerBottom, RIGHT - LEFT, boxTop - headerBottom);
  canvas.line(split, headerBottom, split, boxTop);

  let y = boxTop - 14;
  canvas.text(data.supplierName.toUpperCase(), LEFT + 5, y, { size: 10, bold: true });
  y -= 12;
  if (data.gstin) {
    canvas.text(`GSTIN/UIN: ${data.gstin}`, LEFT + 5, y, { size: 8 });
    y -= 11;
    const state = stateFromGstin(data.gstin);
    if (state) {
      canvas.text(state, LEFT + 5, y, { size: 8 });
      y -= 11;
    }
  }
  if (data.phone) {
    canvas.text(`Phone : ${data.phone}`, LEFT + 5, y, { size: 8 });
    y -= 11;
  }
  if (data.email) canvas.text(`E-Mail : ${data.email}`, LEFT + 5, y, { size: 8 });

  const party = (title: string, start: number) => {
    let py = start;
    canvas.text(title, LEFT + 5, py, { size: 8 });
    py -= 12;
    canvas.text(BUYER.name, LEFT + 5, py, { size: 8.5, bold: true });
    py -= 11;
    for (const line of BUYER.address) {
      canvas.text(line, LEFT + 5, py, { size: 8 });
      py -= 10;
    }
    canvas.text(`GSTIN/UIN : ${BUYER.gstin}`, LEFT + 5, py, { size: 8 });
    py -= 10;
    canvas.text(BUYER.state, LEFT + 5, py, { size: 8 });
    return py - 8;
  };

  const supplierBottom = 730;
  const consigneeBottom = 647;
  const buyerBottom = 568;
  canvas.line(LEFT, supplierBottom, split, supplierBottom);
  party('Consignee (Ship to)', supplierBottom - 11);
  canvas.line(LEFT, consigneeBottom, split, consigneeBottom);
  party('Buyer (Bill to)', consigneeBottom - 11);
  canvas.line(LEFT, buyerBottom, split, buyerBottom);
  canvas.text('Place of Supply    :  Rajasthan', LEFT + 5, buyerBottom - 11, { size: 8 });

  const ewaySplit = 365;
  const datedSplit = 470;
  const halfSplit = split + (RIGHT - split) / 2;
  const rows = [boxTop, 775, 749, supplierBottom, 704, 678, consigneeBottom, 616, headerBottom];
  for (let i = 1; i < rows.length - 1; i += 1) canvas.line(split, rows[i]!, RIGHT, rows[i]!);

  canvas.line(ewaySplit, rows[1]!, ewaySplit, rows[0]!);
  canvas.line(datedSplit, rows[1]!, datedSplit, rows[0]!);
  for (let i = 1; i < 7; i += 1) canvas.line(halfSplit, rows[i + 1]!, halfSplit, rows[i]!);

  const cell = (label: string, value: string, x: number, rowTop: number, boldValue = true) => {
    canvas.text(label, x + 4, rowTop - 10, { size: 7.5 });
    if (value) canvas.text(value, x + 4, rowTop - 21, { size: 8, bold: boldValue });
  };

  cell('Invoice No.', data.invoiceNo, split, rows[0]!);
  cell('e-Way Bill No.', '', ewaySplit, rows[0]!);
  cell('Dated', data.date, datedSplit, rows[0]!);
  cell('Delivery Note', data.deliveryNote, split, rows[1]!);
  cell('Mode/Terms of Payment', '', halfSplit, rows[1]!);
  cell('Reference No. & Date.', '', split, rows[2]!);
  cell('Other References', '', halfSplit, rows[2]!);
  cell("Buyer's Order No.", data.purchaseOrder, split, rows[3]!);
  cell('Dated', data.date, halfSplit, rows[3]!);
  cell('Dispatch Doc No.', data.dispatchNo, split, rows[4]!);
  cell('Delivery Note Date', data.date, halfSplit, rows[4]!);
  cell('Dispatched through', '', split, rows[5]!);
  cell('Destination', 'Jaipur', halfSplit, rows[5]!);
  cell('Bill of Lading/LR-RR No.', '', split, rows[6]!);
  cell('Motor Vehicle No.', data.vehicle, halfSplit, rows[6]!);
  canvas.text('Terms of Delivery', split + 4, rows[7]! - 11, { size: 7.5 });

  const mid = 315;

  // Goods table
  const tableTop = headerBottom;
  const totalTop = 286;
  const totalBottom = 268;
  const taxTopLimit = totalTop + 58;
  let pageTableTop = tableTop;
  drawGoodsHeader(canvas, pageTableTop);
  let ty = pageTableTop - 39;
  let pageIndex = 0;

  const groupHeight = (group: GoodsGroup) => {
    const styleLine = group.style && group.style !== group.description ? 1 : 0;
    return 12 + (styleLine + group.sizes.length) * 10 + 5;
  };

  const closeGoodsPage = (bottom: number) => {
    canvas.rect(LEFT, bottom, RIGHT - LEFT, pageTableTop - bottom);
    for (const x of [COL.desc, COL.hsn, COL.qty, COL.rate, COL.per, COL.amount]) canvas.line(x, bottom, x, pageTableTop);
  };

  data.groups.forEach((group, index) => {
    const height = groupHeight(group);
    const last = index === data.groups.length - 1;
    const limit = last ? taxTopLimit : 60;
    if (ty - height < limit && ty < pageTableTop - 40) {
      closeGoodsPage(40);
      canvas.newPage();
      pageIndex += 1;
      drawTitle(canvas, copyLabel);
      pageTableTop = 800;
      drawGoodsHeader(canvas, pageTableTop);
      canvas.text(`Invoice No. ${data.invoiceNo}`, LEFT + 4, 806, { size: 8 });
      ty = pageTableTop - 39;
    }
    canvas.text(String(index + 1), (LEFT + COL.desc) / 2, ty, { size: 8, align: 'center' });
    canvas.text(group.description, COL.desc + 4, ty, { size: 8.5, bold: true });
    canvas.text(group.hsn, COL.hsn + 4, ty, { size: 8 });
    canvas.text(`${group.qty} ${group.unit}`, COL.rate - 5, ty, { size: 8, bold: true, align: 'right' });
    canvas.text(group.rate === null ? '' : money(group.rate), COL.per - 5, ty, { size: 8, align: 'right' });
    canvas.text(group.unit, COL.amount - 5, ty, { size: 8, align: 'right' });
    canvas.text(group.amount === null ? '' : money(group.amount), RIGHT - 5, ty, { size: 8, bold: true, align: 'right' });
    ty -= 12;
    if (group.style && group.style !== group.description) {
      canvas.text(group.style, COL.desc + 10, ty, { size: 8, italic: true });
      ty -= 10;
    }
    for (const size of group.sizes) {
      canvas.text(`${size.size}-${size.qty}`, COL.desc + 10, ty, { size: 8, italic: true });
      ty -= 10;
    }
    ty -= 5;
  });
  void pageIndex;

  if (ty < taxTopLimit) {
    closeGoodsPage(40);
    canvas.newPage();
    drawTitle(canvas, copyLabel);
    pageTableTop = 800;
    drawGoodsHeader(canvas, pageTableTop);
    ty = pageTableTop - 39;
  }

  // Subtotal sits above the tax lines, inside the amount column.
  let taxY = Math.max(totalTop + 46, Math.min(ty - 16, totalTop + 46));
  if (ty - 16 < totalTop + 46) taxY = ty - 16;
  const subtotalY = taxY + 14;
  if (data.subtotal !== null) {
    canvas.line(COL.amount, subtotalY + 11, RIGHT, subtotalY + 11);
    canvas.text(money(data.subtotal), RIGHT - 5, subtotalY, { size: 8, align: 'right' });
  }

  const half = data.gstPercent === null ? null : data.gstPercent / 2;
  const interstate = data.interstate;
  const taxLines: { label: string; rate: number; amount: number; italic: boolean }[] = [];
  if (data.cgst !== null && half !== null) {
    if (interstate) {
      taxLines.push({ label: `Output IGST@${data.gstPercent}%`, rate: data.gstPercent ?? 0, amount: round2(data.cgst + (data.sgst ?? 0)), italic: true });
    } else {
      taxLines.push({ label: `Output CGST@${half}%`, rate: half, amount: data.cgst, italic: true });
      taxLines.push({ label: `Output SGST@${half}%`, rate: half, amount: data.sgst ?? 0, italic: true });
    }
  }
  for (const line of taxLines) {
    canvas.text(line.label, COL.hsn - 5, taxY, { size: 8, bold: true, italic: true, align: 'right' });
    canvas.text(money(line.rate), COL.per - 5, taxY, { size: 8, align: 'right' });
    canvas.text('%', COL.amount - 5, taxY, { size: 8, align: 'right' });
    canvas.text(money(line.amount), RIGHT - 5, taxY, { size: 8, bold: true, align: 'right' });
    taxY -= 12;
  }
  canvas.text('R/f', COL.hsn - 5, taxY, { size: 8, bold: true, italic: true, align: 'right' });
  canvas.text(money(data.roundOff), RIGHT - 5, taxY, { size: 8, align: 'right' });

  const rowTop = Math.min(totalTop, taxY - 8);
  const rowBottom = rowTop - 18;
  drawGoodsFrame(canvas, pageTableTop, rowTop, rowBottom);
  canvas.text('Total', COL.hsn - 5, rowBottom + 5, { size: 8, align: 'right' });
  canvas.text(`${data.units} pcs`, COL.rate - 5, rowBottom + 5, { size: 8, bold: true, align: 'right' });
  if (data.total !== null) {
    const amount = money(data.total);
    canvas.text(amount, RIGHT - 5, rowBottom + 5, { size: 9, bold: true, align: 'right' });
    canvas.rupee(RIGHT - 8 - textWidth(amount, 9, true) - 10, rowBottom + 5, 9);
  }

  let sy = rowBottom - 11;
  canvas.text('Amount Chargeable (in words)', LEFT + 4, sy, { size: 7.5 });
  canvas.text('E. & O.E', RIGHT - 5, sy, { size: 7.5, italic: true, align: 'right' });
  sy -= 13;
  if (data.total !== null) canvas.text(amountWords(data.total), LEFT + 4, sy, { size: 9, bold: true });

  // HSN summary
  const hsnTop = sy - 6;
  const h = {
    hsn: LEFT,
    value: 188,
    cgst: 274,
    cgstAmount: 318,
    sgst: 382,
    sgstAmount: 426,
    total: 490,
  };
  const headerBottomLine = hsnTop - 24;
  canvas.text('HSN/SAC', (h.hsn + h.value) / 2, hsnTop - 15, { size: 7.5, align: 'center' });
  canvas.text('Taxable', (h.value + h.cgst) / 2, hsnTop - 10, { size: 7.5, align: 'center' });
  canvas.text('Value', (h.value + h.cgst) / 2, hsnTop - 20, { size: 7.5, align: 'center' });
  if (interstate) {
    canvas.text('IGST', (h.cgst + h.total) / 2, hsnTop - 9, { size: 7.5, align: 'center' });
    canvas.text('Rate', (h.cgst + h.cgstAmount) / 2, hsnTop - 20, { size: 7.5, align: 'center' });
    canvas.text('Amount', (h.cgstAmount + h.total) / 2, hsnTop - 20, { size: 7.5, align: 'center' });
  } else {
    canvas.text('CGST', (h.cgst + h.sgst) / 2, hsnTop - 9, { size: 7.5, align: 'center' });
    canvas.text('SGST/UTGST', (h.sgst + h.total) / 2, hsnTop - 9, { size: 7.5, align: 'center' });
    canvas.text('Rate', (h.cgst + h.cgstAmount) / 2, hsnTop - 20, { size: 7.5, align: 'center' });
    canvas.text('Amount', (h.cgstAmount + h.sgst) / 2, hsnTop - 20, { size: 7.5, align: 'center' });
    canvas.text('Rate', (h.sgst + h.sgstAmount) / 2, hsnTop - 20, { size: 7.5, align: 'center' });
    canvas.text('Amount', (h.sgstAmount + h.total) / 2, hsnTop - 20, { size: 7.5, align: 'center' });
  }
  canvas.text('Total', (h.total + RIGHT) / 2, hsnTop - 10, { size: 7.5, align: 'center' });
  canvas.text('Tax Amount', (h.total + RIGHT) / 2, hsnTop - 20, { size: 7.5, align: 'center' });
  canvas.line(LEFT, headerBottomLine, RIGHT, headerBottomLine);
  if (!interstate) canvas.line(h.cgst, hsnTop - 12, h.total, hsnTop - 12);
  else canvas.line(h.cgst, hsnTop - 12, h.total, hsnTop - 12);

  sy = headerBottomLine - 11;
  const rowStep = data.hsnRows.length > 4 ? 9 : 11;
  for (const row of data.hsnRows) {
    canvas.text(row.hsn || '-', (h.hsn + h.value) / 2, sy, { size: 8, align: 'center' });
    canvas.text(money(row.taxable), h.cgst - 5, sy, { size: 8, align: 'right' });
    if (interstate) {
      canvas.text(data.gstPercent === null ? '' : `${money(data.gstPercent)}%`, h.cgstAmount - 5, sy, { size: 8, align: 'right' });
      canvas.text(money(row.cgst + row.sgst), h.total - 5, sy, { size: 8, align: 'right' });
    } else {
      canvas.text(half === null ? '' : `${money(half)}%`, h.cgstAmount - 5, sy, { size: 8, align: 'right' });
      canvas.text(money(row.cgst), h.sgst - 5, sy, { size: 8, align: 'right' });
      canvas.text(half === null ? '' : `${money(half)}%`, h.sgstAmount - 5, sy, { size: 8, align: 'right' });
      canvas.text(money(row.sgst), h.total - 5, sy, { size: 8, align: 'right' });
    }
    canvas.text(money(row.cgst + row.sgst), RIGHT - 5, sy, { size: 8, align: 'right' });
    sy -= rowStep;
  }
  const totalLine = sy + rowStep - 4;
  canvas.line(LEFT, totalLine, RIGHT, totalLine);
  sy = totalLine - 11;
  canvas.text('Total', h.value - 5, sy, { size: 8, bold: true, align: 'right' });
  if (data.subtotal !== null) canvas.text(money(data.subtotal), h.cgst - 5, sy, { size: 8, bold: true, align: 'right' });
  if (interstate) {
    canvas.text(money((data.cgst ?? 0) + (data.sgst ?? 0)), h.total - 5, sy, { size: 8, bold: true, align: 'right' });
  } else {
    canvas.text(money(data.cgst ?? 0), h.sgst - 5, sy, { size: 8, bold: true, align: 'right' });
    canvas.text(money(data.sgst ?? 0), h.total - 5, sy, { size: 8, bold: true, align: 'right' });
  }
  canvas.text(money((data.cgst ?? 0) + (data.sgst ?? 0)), RIGHT - 5, sy, { size: 8, bold: true, align: 'right' });
  const hsnBottom = sy - 4;
  canvas.rect(LEFT, hsnBottom, RIGHT - LEFT, hsnTop - hsnBottom);
  const separators = interstate
    ? [h.value, h.cgst, h.cgstAmount, h.total]
    : [h.value, h.cgst, h.cgstAmount, h.sgst, h.sgstAmount, h.total];
  for (const x of separators) {
    const start = x === h.cgstAmount || x === h.sgstAmount ? hsnTop - 12 : hsnTop;
    canvas.line(x, hsnBottom, x, start);
  }

  sy = hsnBottom - 13;
  canvas.text('Tax Amount (in words) :', LEFT + 4, sy, { size: 8 });
  canvas.text(amountWords((data.cgst ?? 0) + (data.sgst ?? 0)), LEFT + 96, sy, { size: 8, bold: true });

  // Footer
  const footerBottom = 40;
  const footerTop = Math.min(143, sy - 7);
  canvas.rect(LEFT, footerBottom, RIGHT - LEFT, footerTop - footerBottom);
  canvas.line(mid, footerBottom, mid, footerTop);

  const bankTop = footerTop - 32;
  canvas.text("Company's Bank Details", (mid + RIGHT) / 2, bankTop, { size: 8, align: 'center' });
  canvas.text('Bank Name', mid + 6, bankTop - 12, { size: 8 });
  canvas.text(':', mid + 82, bankTop - 12, { size: 8 });
  canvas.text('A/c No.', mid + 6, bankTop - 23, { size: 8 });
  canvas.text(':', mid + 82, bankTop - 23, { size: 8 });
  canvas.text('Branch & IFS Code', mid + 6, bankTop - 34, { size: 8 });
  canvas.text(':', mid + 82, bankTop - 34, { size: 8 });
  canvas.line(mid, bankTop - 41, RIGHT, bankTop - 41);
  canvas.text(`for ${data.supplierName.toUpperCase()}`, RIGHT - 5, bankTop - 52, { size: 8, bold: true, align: 'right' });
  canvas.text('Authorised Signatory', RIGHT - 5, footerBottom + 5, { size: 8, align: 'right' });

  canvas.text("Company's PAN", LEFT + 4, footerBottom + 41, { size: 8 });
  canvas.text(':', LEFT + 92, footerBottom + 41, { size: 8 });
  if (data.pan) canvas.text(data.pan, LEFT + 102, footerBottom + 41, { size: 8, bold: true });
  canvas.text('Declaration', LEFT + 4, footerBottom + 30, { size: 8 });
  canvas.text('We declare that this invoice shows the actual price of the', LEFT + 4, footerBottom + 19, { size: 7.5 });
  canvas.text('goods described and that all particulars are true and correct.', LEFT + 4, footerBottom + 8, { size: 7.5 });
  canvas.text('This is a Computer Generated Invoice', PAGE_W / 2, 26, { size: 8, align: 'center' });
}

interface InvoiceData {
  supplierName: string;
  gstin: string | null;
  phone: string | null;
  email: string | null;
  invoiceNo: string;
  deliveryNote: string;
  purchaseOrder: string;
  dispatchNo: string;
  vehicle: string;
  date: string;
  groups: GoodsGroup[];
  units: number;
  subtotal: number | null;
  gstPercent: number | null;
  cgst: number | null;
  sgst: number | null;
  roundOff: number;
  total: number | null;
  hsnRows: { hsn: string; taxable: number; cgst: number; sgst: number }[];
  pan: string;
  interstate: boolean;
}

/**
 * Creates the dispatch invoice in the vendor tax-invoice format, with an original copy
 * and a duplicate copy for the transporter. The file is stored with the dispatch.
 */
export async function generateDispatchInvoice(dispatchId: string) {
  const dispatch = await prisma.dispatch.findUnique({
    where: { id: dispatchId },
    include: {
      vendorPo: {
        include: {
          vendor: {
            select: {
              name: true,
              warehouseName: true,
              phone: true,
              gstin: true,
              gstPercent: true,
              users: { select: { email: true } },
            },
          },
          salesOrder: { select: { poNo: true } },
        },
      },
      lines: {
        include: {
          allocation: {
            include: {
              line: { select: { sku: true, title: true, hsn: true, productId: true } },
              product: { select: { name: true, category: true, size: true, styleId: true, masterSku: true, unit: true } },
            },
          },
        },
      },
    },
  });
  if (!dispatch) throw new Error('Dispatch not found');

  const po = dispatch.vendorPo;
  const snapshot = (po.vendorSnapshot ?? null) as Snapshot | null;
  const supplierName = snapshot?.warehouseName || po.vendor.warehouseName || snapshot?.name || po.vendor.name || '';
  const gstin = snapshot?.gstin ?? po.vendor.gstin;
  const phone = snapshot?.phone ?? po.vendor.phone;
  const gstPercent = snapshot?.gstPercent ?? (po.vendor.gstPercent === null ? null : Number(po.vendor.gstPercent));
  const email = po.vendor.users.find((user) => user.email)?.email ?? null;

  const items: ItemLine[] = dispatch.lines.map((line) => {
    const source = line.allocation.line;
    const product = line.allocation.product;
    const sku = source.sku;
    const dash = sku.lastIndexOf('-');
    return {
      sku,
      size: product.size || (dash > 0 ? sku.slice(dash + 1) : sku),
      style: product.styleId || product.masterSku || (dash > 0 ? sku.slice(0, dash) : sku),
      description: goodsDescription(product.category, product.name, source.title, sku),
      hsn: source.hsn || '',
      qty: line.qty,
      rate: line.allocation.whRate === null ? null : Number(line.allocation.whRate),
      unit: product.unit || 'pcs',
    };
  }).sort((a, b) => a.style.localeCompare(b.style) || a.sku.localeCompare(b.sku));

  const groups = groupGoods(items);
  const units = items.reduce((n, item) => n + item.qty, 0);
  const known = groups.every((group) => group.amount !== null);
  const subtotal = known ? round2(groups.reduce((n, group) => n + (group.amount ?? 0), 0)) : null;
  const tax = subtotal === null || gstPercent === null ? (subtotal === null ? null : 0) : round2((subtotal * gstPercent) / 100);
  const cgst = tax === null ? null : round2(tax / 2);
  const sgst = tax === null || cgst === null ? null : round2(tax - cgst);
  const beforeRound = subtotal === null || tax === null ? null : round2(subtotal + tax);
  const total = beforeRound === null ? null : Math.round(beforeRound);
  const roundOff = beforeRound === null || total === null ? 0 : round2(total - beforeRound);

  const hsnMap = new Map<string, { hsn: string; taxable: number; cgst: number; sgst: number }>();
  for (const group of groups) {
    if (group.amount === null) continue;
    const row = hsnMap.get(group.hsn) ?? { hsn: group.hsn, taxable: 0, cgst: 0, sgst: 0 };
    row.taxable = round2(row.taxable + group.amount);
    hsnMap.set(group.hsn, row);
  }
  const hsnRows = [...hsnMap.values()];
  if (subtotal && cgst !== null && sgst !== null) {
    let assignedCgst = 0;
    let assignedSgst = 0;
    hsnRows.forEach((row, index) => {
      if (index === hsnRows.length - 1) {
        row.cgst = round2(cgst - assignedCgst);
        row.sgst = round2(sgst - assignedSgst);
      } else {
        row.cgst = round2((cgst * row.taxable) / subtotal);
        row.sgst = round2((sgst * row.taxable) / subtotal);
        assignedCgst = round2(assignedCgst + row.cgst);
        assignedSgst = round2(assignedSgst + row.sgst);
      }
    });
  }

  const invoiceNo = `${dispatch.seq}/${financialYear(dispatch.dispatchedAt)}`;
  const data: InvoiceData = {
    supplierName,
    gstin,
    phone,
    email,
    invoiceNo,
    deliveryNote: dispatch.challanNo && !dispatch.challanNo.startsWith('INV-') ? dispatch.challanNo : '',
    purchaseOrder: po.number,
    dispatchNo: dispatch.number,
    vehicle: dispatch.vehicleNo || '',
    date: invoiceDate(dispatch.dispatchedAt),
    groups,
    units,
    subtotal,
    gstPercent,
    cgst,
    sgst,
    roundOff,
    total,
    hsnRows,
    pan: panFromGstin(gstin),
    interstate: !!gstin && gstin.length >= 2 && !gstin.startsWith('08'),
  };

  const canvas = new Canvas();
  drawCopy(canvas, '(ORIGINAL FOR RECIPIENT)', data);
  canvas.newPage();
  drawCopy(canvas, '(DUPLICATE FOR TRANSPORTER)', data);

  const stored = `${dispatch.id}.pdf`;
  await mkdir(ROOT, { recursive: true });
  await writeFile(invoicePath(stored), canvas.build());
  const saved = {
    invoiceFileName: `INV-${dispatch.number}.pdf`,
    invoiceStoredName: stored,
    invoiceMimeType: 'application/pdf',
    challanNo: dispatch.challanNo,
  };
  await prisma.dispatch.update({
    where: { id: dispatch.id },
    data: {
      invoiceFileName: saved.invoiceFileName,
      invoiceStoredName: saved.invoiceStoredName,
      invoiceMimeType: saved.invoiceMimeType,
    },
  });
  return saved;
}
