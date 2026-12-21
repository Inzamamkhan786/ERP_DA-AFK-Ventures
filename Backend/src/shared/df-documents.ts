import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../Dispatch_Invoice/DF');

export function dfDocumentPath(storedName: string) {
  return path.join(ROOT, storedName);
}

const ascii = (value: string) => value
  .replace(/[‘’]/g, "'")
  .replace(/[“”]/g, '"')
  .replace(/[–—]/g, '-')
  .replace(/₹/g, 'Rs.')
  .replace(/[^\x20-\x7E]/g, '?');
const pdfText = (value: string) => ascii(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
export const money = (value: number) => value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

const PAGE_W = 595;
const PAGE_H = 842;

type Align = 'left' | 'center' | 'right';

const WIDTHS: Record<string, number> = {
  ' ': 278, '!': 278, '"': 355, '#': 556, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333, ',': 278, '-': 333, '.': 278, '/': 278,
  ':': 278, ';': 278, '@': 1015,
};

function textWidth(value: string, size: number, bold: boolean) {
  let units = 0;
  for (const char of value) {
    if (WIDTHS[char] !== undefined) units += WIDTHS[char]!;
    else if (char >= '0' && char <= '9') units += 556;
    else if (char >= 'A' && char <= 'Z') units += 'IJ'.includes(char) ? 278 : 'MW'.includes(char) ? 900 : 700;
    else if (char >= 'a' && char <= 'z') units += 'ijl'.includes(char) ? 240 : 'mw'.includes(char) ? 800 : 'ftr'.includes(char) ? 330 : 540;
    else units += 556;
  }
  return (units / 1000) * size * (bold ? 1.04 : 1);
}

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

  line(x1: number, y1: number, x2: number, y2: number) {
    this.page.push(`0.6 w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  }

  rect(x: number, y: number, w: number, h: number) {
    this.page.push(`0.6 w ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
  }

  rupee(x: number, y: number, size = 9) {
    const w = size * 0.62;
    const top = y + size * 0.72;
    this.line(x, top, x + w, top);
    this.line(x, top - size * 0.2, x + w, top - size * 0.2);
    this.line(x + w * 0.3, top, x + w * 0.3, y + size * 0.38);
    this.line(x + w * 0.3, y + size * 0.38, x + w * 0.72, top - size * 0.2);
    this.line(x + w * 0.22, top - size * 0.4, x + w * 0.9, y);
  }

  build() {
    const objects: string[] = [];
    const pageCount = this.pages.length;
    const fontRegular = 3 + pageCount * 2;
    objects.push('<< /Type /Catalog /Pages 2 0 R >>');
    objects.push(`<< /Type /Pages /Kids [${this.pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pageCount} >>`);
    this.pages.forEach((content, i) => {
      const pageId = 3 + i * 2;
      const stream = content.join('\n');
      objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontRegular + 1} 0 R /F3 ${fontRegular + 2} 0 R /F4 ${fontRegular + 3} 0 R >> >> /Contents ${pageId + 1} 0 R >>`);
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

export function amountWords(value: number) {
  const rounded = round2(Math.abs(value));
  const rupees = Math.floor(rounded);
  const paise = Math.round((rounded - rupees) * 100);
  if (!paise) return `INR ${numberWords(rupees)} Only`;
  return `INR ${numberWords(rupees)} and ${numberWords(paise)} paise Only`;
}

export function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function challanDate(date: Date) {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function invoiceDate(date: Date) {
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit', timeZone: 'UTC' }).replace(/ /g, '-');
}

function longDate(date: Date) {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).toUpperCase();
}

async function save(name: string, buffer: Buffer) {
  await mkdir(ROOT, { recursive: true });
  await writeFile(dfDocumentPath(name), buffer);
  return name;
}

export interface ChallanDocument {
  id: string;
  number: string;
  challanDate: Date;
  brand: string | null;
  vendorName: string;
  gstin: string | null;
  lines: { masterSku: string; asin: string | null; qty: number; rate: number; amount: number }[];
  gstPercent: number;
}

/** Delivery challan in the vendor's DF Challn layout. */
export async function writeChallanPdf(doc: ChallanDocument) {
  const canvas = new Canvas();
  const left = 36;
  const right = 559;
  const cols = [left, 78, 230, 340, 410, 480, right];
  const rowH = 15;
  const lines = doc.lines;
  const perPage = 38;
  const pages = Math.max(1, Math.ceil(lines.length / perPage));
  const taxable = round2(lines.reduce((sum, line) => sum + line.amount, 0));
  const gst = round2((taxable * doc.gstPercent) / 100);
  const total = round2(taxable + gst);
  const pieces = lines.reduce((sum, line) => sum + line.qty, 0);

  for (let page = 0; page < pages; page += 1) {
    if (page > 0) canvas.newPage();
    canvas.text(`GST : ${doc.gstin ?? ''}`, left, 812, { size: 8 });
    canvas.text('Delivery Challan', 430, 812, { size: 11, bold: true, align: 'center' });
    canvas.text(doc.vendorName.toUpperCase(), (left + right) / 2, 782, { size: 18, bold: true, align: 'center' });

    const headerTop = 752;
    canvas.rect(left, 676, right - left, headerTop - 676);
    canvas.line(300, 676, 300, 734);
    canvas.line(left, 734, right, 734);
    canvas.line(left, 716, right, 716);
    canvas.line(left, 696, right, 696);
    canvas.text('M/s.', left + 6, 740, { size: 8 });
    canvas.text(':', left + 62, 740, { size: 8 });
    canvas.text('DA AFK VENTURES PVT LTD', left + 72, 740, { size: 8 });
    canvas.text('Address', left + 6, 722, { size: 8 });
    canvas.text(':', left + 62, 722, { size: 8 });
    canvas.text('Kusum Vihar, Vatika Road, Jaipur', left + 72, 722, { size: 8 });
    canvas.text('Ref. By', left + 6, 703, { size: 8 });
    canvas.text(':', left + 62, 703, { size: 8 });
    canvas.text('Trans.', left + 6, 683, { size: 8 });
    canvas.text(':', left + 62, 683, { size: 8 });

    canvas.text('Challan No.', 306, 740, { size: 8 });
    canvas.text(':', 372, 740, { size: 8 });
    canvas.text(doc.number, 382, 740, { size: 8, bold: true });
    canvas.text('Date', 306, 722, { size: 8 });
    canvas.text(':', 372, 722, { size: 8 });
    canvas.text(challanDate(doc.challanDate), 382, 722, { size: 8 });
    canvas.text('LR No.', 306, 703, { size: 8 });
    canvas.text(':', 372, 703, { size: 8 });
    canvas.text('Brand Name :', 306, 683, { size: 8 });
    canvas.text(doc.brand ?? '', 382, 683, { size: 8 });

    const tableTop = 668;
    const headerBottom = tableTop - 18;
    const chunk = lines.slice(page * perPage, (page + 1) * perPage);
    const last = page === pages - 1;
    const bodyBottom = headerBottom - Math.max(chunk.length, 1) * rowH;
    canvas.rect(left, bodyBottom, right - left, tableTop - bodyBottom);
    canvas.line(left, headerBottom, right, headerBottom);
    for (const x of cols.slice(1, -1)) canvas.line(x, bodyBottom, x, tableTop);
    const headings = ['S. No.', 'Particular', 'ASIN', 'Total Pcs', 'Rate', 'Amount'];
    headings.forEach((heading, i) => {
      canvas.text(heading, (cols[i]! + cols[i + 1]!) / 2, tableTop - 12, { size: 8, bold: true, align: 'center' });
    });

    chunk.forEach((line, i) => {
      const y = headerBottom - (i + 1) * rowH;
      if (i < chunk.length - 1) canvas.line(left, y, right, y);
      const baseline = y + 4;
      const index = page * perPage + i + 1;
      canvas.text(String(index), (cols[0]! + cols[1]!) / 2, baseline, { size: 8, align: 'center' });
      canvas.text(line.masterSku, (cols[1]! + cols[2]!) / 2, baseline, { size: 8, align: 'center' });
      canvas.text(line.asin ?? '', (cols[2]! + cols[3]!) / 2, baseline, { size: 8, align: 'center' });
      canvas.text(line.qty ? String(line.qty) : '', (cols[3]! + cols[4]!) / 2, baseline, { size: 8, align: 'center' });
      canvas.text(money(line.rate), (cols[4]! + cols[5]!) / 2, baseline, { size: 8, align: 'center' });
      canvas.text(money(line.amount), (cols[5]! + cols[6]!) / 2, baseline, { size: 8, align: 'center' });
    });

    if (last) {
      let y = bodyBottom;
      const totalRow = (label: string, value: string, labelX = 340, bold = false) => {
        const bottom = y - 16;
        canvas.rect(left, bottom, right - left, 16);
        canvas.line(230, bottom, 230, y);
        if (label === 'Total') {
          canvas.text('Total', (left + 230) / 2, bottom + 5, { size: 8, bold: true, align: 'center' });
          canvas.line(340, bottom, 340, y);
          canvas.line(410, bottom, 410, y);
          canvas.text(value, (340 + 410) / 2, bottom + 5, { size: 8, bold: true, align: 'center' });
        } else {
          canvas.line(410, bottom, 410, y);
          canvas.line(480, bottom, 480, y);
          canvas.text(label, labelX, bottom + 5, { size: 8, bold, align: 'center' });
          canvas.text(value, (480 + right) / 2, bottom + 5, { size: 8, bold, align: 'center' });
        }
        y = bottom;
      };
      totalRow('Total', String(pieces));
      totalRow('Taxable Value', money(taxable), 375);
      totalRow('GST', money(gst), 375);
      totalRow('Total Value', money(total), 375, true);

      y -= 28;
      canvas.text(`For : ${doc.vendorName}`, 410, y, { size: 8, bold: true });
      canvas.text("Receiver's Sign", left, 70, { size: 8 });
      canvas.line(left, 66, left + 130, 66);
    } else {
      canvas.text('Continued on next page', right, bodyBottom - 14, { size: 8, align: 'right' });
    }
  }

  return save(`challan-${doc.id}.pdf`, canvas.build());
}

export interface InvoiceLine {
  description: string;
  hsn: string;
  gstPercent: number;
  qty: number;
  rate: number;
  amount: number;
  challans: string;
  period: string;
}

export interface InvoiceDocument {
  id: string;
  number: string;
  invoiceDate: Date;
  vendorName: string;
  gstin: string | null;
  gstPercent: number;
  lines: InvoiceLine[];
}

/** Weekly DF invoice in the Click&Kart tax invoice layout, listing the challans it covers. */
export async function writeDfInvoicePdf(doc: InvoiceDocument) {
  const canvas = new Canvas();
  const left = 28;
  const right = 567;
  const split = 300;
  canvas.text('Tax Invoice', PAGE_W / 2, 817, { size: 11, bold: true, align: 'center' });

  const boxTop = 803;
  const headerBottom = 560;
  canvas.rect(left, headerBottom, right - left, boxTop - headerBottom);
  canvas.line(split, headerBottom, split, boxTop);

  let y = boxTop - 14;
  canvas.text(doc.vendorName.toUpperCase(), left + 5, y, { size: 10, bold: true });
  y -= 12;
  if (doc.gstin) {
    canvas.text(`GSTIN/UIN: ${doc.gstin}`, left + 5, y, { size: 8 });
    y -= 11;
    if (doc.gstin.startsWith('08')) canvas.text('State Name : Rajasthan, Code : 08', left + 5, y, { size: 8 });
    else canvas.text(`State Code : ${doc.gstin.slice(0, 2)}`, left + 5, y, { size: 8 });
  }

  const buyerTop = 690;
  canvas.line(left, buyerTop, split, buyerTop);
  canvas.text('Buyer (Bill to)', left + 5, buyerTop - 12, { size: 8 });
  canvas.text('Da Afk Ventures Private Limited', left + 5, buyerTop - 24, { size: 8.5, bold: true });
  canvas.text('Plot No 1-A, Cabin -1 Ground Floor, Kusum Vihar,', left + 5, buyerTop - 35, { size: 8 });
  canvas.text('Vatika Road, Jaipur, Jaipur', left + 5, buyerTop - 45, { size: 8 });
  canvas.text('GSTIN/UIN  : 08AALCD3054B1ZY', left + 5, buyerTop - 56, { size: 8 });
  canvas.text('State Name  : Rajasthan, Code : 08', left + 5, buyerTop - 66, { size: 8 });

  const mid = split + (right - split) / 2;
  const rows = [boxTop, 775, 747, 719, 691, 663, 635, 607, headerBottom];
  for (let i = 1; i < rows.length - 1; i += 1) canvas.line(split, rows[i]!, right, rows[i]!);
  for (let i = 0; i < 7; i += 1) canvas.line(mid, rows[i + 1]!, mid, rows[i]!);
  const cell = (label: string, value: string, x: number, top: number) => {
    canvas.text(label, x + 4, top - 10, { size: 7.5 });
    if (value) canvas.text(value, x + 4, top - 21, { size: 8, bold: true });
  };
  cell('Invoice No.', doc.number, split, rows[0]!);
  cell('Dated', invoiceDate(doc.invoiceDate), mid, rows[0]!);
  cell('Delivery Note', '', split, rows[1]!);
  cell('Mode/Terms of Payment', '', mid, rows[1]!);
  cell('Reference No. & Date.', '', split, rows[2]!);
  cell('Other References', '', mid, rows[2]!);
  cell("Buyer's Order No.", '', split, rows[3]!);
  cell('Dated', '', mid, rows[3]!);
  cell('Dispatch Doc No.', '', split, rows[4]!);
  cell('Delivery Note Date', '', mid, rows[4]!);
  cell('Dispatched through', '', split, rows[5]!);
  cell('Destination', '', mid, rows[5]!);
  canvas.text('Terms of Delivery', split + 4, rows[6]! - 11, { size: 7.5 });

  const cols = { desc: 50, hsn: 280, gst: 325, qty: 365, rate: 425, per: 475, amount: 505 };
  const tableTop = headerBottom;
  const headerLine = tableTop - 24;
  canvas.text('Sl', left + 8, tableTop - 10, { size: 7.5, align: 'center' });
  canvas.text('No.', left + 8, tableTop - 19, { size: 7.5, align: 'center' });
  canvas.text('Description of Goods', (cols.desc + cols.hsn) / 2, tableTop - 15, { size: 8, align: 'center' });
  canvas.text('HSN/SAC', (cols.hsn + cols.gst) / 2, tableTop - 15, { size: 8, align: 'center' });
  canvas.text('GST', (cols.gst + cols.qty) / 2, tableTop - 10, { size: 8, align: 'center' });
  canvas.text('Rate', (cols.gst + cols.qty) / 2, tableTop - 20, { size: 8, align: 'center' });
  canvas.text('Quantity', (cols.qty + cols.rate) / 2, tableTop - 15, { size: 8, align: 'center' });
  canvas.text('Rate', (cols.rate + cols.per) / 2, tableTop - 15, { size: 8, align: 'center' });
  canvas.text('per', (cols.per + cols.amount) / 2, tableTop - 15, { size: 8, align: 'center' });
  canvas.text('Amount', (cols.amount + right) / 2, tableTop - 15, { size: 8, align: 'center' });
  canvas.line(left, headerLine, right, headerLine);

  let ty = headerLine - 14;
  doc.lines.forEach((line, index) => {
    canvas.text(String(index + 1), left + 8, ty, { size: 8, align: 'center' });
    canvas.text(line.description, cols.desc + 4, ty, { size: 8, bold: true });
    canvas.text(line.hsn, cols.hsn + 4, ty, { size: 8 });
    canvas.text(`${line.gstPercent} %`, cols.qty - 5, ty, { size: 8, align: 'right' });
    canvas.text(`${line.qty} PCS`, cols.rate - 5, ty, { size: 8, bold: true, align: 'right' });
    canvas.text(money(line.rate), cols.per - 5, ty, { size: 8, align: 'right' });
    canvas.text('PCS', cols.amount - 5, ty, { size: 8, align: 'right' });
    canvas.text(money(line.amount), right - 5, ty, { size: 8, bold: true, align: 'right' });
    ty -= 11;
    canvas.text(line.challans, cols.desc + 14, ty, { size: 8, italic: true });
    ty -= 11;
    canvas.text(line.period, cols.desc + 14, ty, { size: 8, italic: true });
    ty -= 16;
  });

  const taxable = round2(doc.lines.reduce((sum, line) => sum + line.amount, 0));
  const tax = round2((taxable * doc.gstPercent) / 100);
  const interstate = !!doc.gstin && doc.gstin.length >= 2 && !doc.gstin.startsWith('08');
  const cgst = round2(tax / 2);
  const sgst = round2(tax / 2);
  const beforeRound = round2(taxable + (interstate ? tax : cgst + sgst));
  const total = Math.round(beforeRound);
  const roundOff = round2(total - beforeRound);
  const units = doc.lines.reduce((sum, line) => sum + line.qty, 0);

  const taxY = 330;
  if (interstate) {
    canvas.text('IGST', cols.hsn - 5, taxY, { size: 8, bold: true, align: 'right' });
    canvas.text(money(tax), right - 5, taxY, { size: 8, align: 'right' });
    canvas.text('Rounding Off', cols.hsn - 5, taxY - 12, { size: 8, bold: true, italic: true, align: 'right' });
    canvas.text(money(roundOff), right - 5, taxY - 12, { size: 8, align: 'right' });
  } else {
    canvas.text('CGST', cols.hsn - 5, taxY, { size: 8, bold: true, align: 'right' });
    canvas.text(money(cgst), right - 5, taxY, { size: 8, align: 'right' });
    canvas.text('SGST', cols.hsn - 5, taxY - 12, { size: 8, bold: true, align: 'right' });
    canvas.text(money(sgst), right - 5, taxY - 12, { size: 8, align: 'right' });
    canvas.text('Rounding Off', cols.hsn - 5, taxY - 24, { size: 8, bold: true, italic: true, align: 'right' });
    canvas.text(money(roundOff), right - 5, taxY - 24, { size: 8, align: 'right' });
  }

  const totalTop = 286;
  const totalBottom = 268;
  canvas.rect(left, totalBottom, right - left, tableTop - totalBottom);
  for (const x of [cols.desc, cols.hsn, cols.gst, cols.qty, cols.rate, cols.per, cols.amount]) canvas.line(x, totalTop, x, tableTop);
  canvas.line(left, totalTop, right, totalTop);
  for (const x of [cols.qty, cols.rate, cols.amount]) canvas.line(x, totalBottom, x, totalTop);
  canvas.text('Total', cols.hsn - 5, totalBottom + 5, { size: 8, align: 'right' });
  canvas.text(`${units} PCS`, cols.rate - 5, totalBottom + 5, { size: 8, bold: true, align: 'right' });
  const totalText = money(total);
  canvas.text(totalText, right - 5, totalBottom + 5, { size: 9, bold: true, align: 'right' });
  canvas.rupee(right - 8 - textWidth(totalText, 9, true) - 10, totalBottom + 5, 9);

  const wordsTop = totalBottom;
  const wordsBottom = 226;
  canvas.rect(left, wordsBottom, right - left, wordsTop - wordsBottom);
  canvas.text('Amount Chargeable (in words)', left + 4, wordsTop - 11, { size: 7.5 });
  canvas.text('E. & O.E', right - 5, wordsTop - 11, { size: 7.5, align: 'right' });
  canvas.text(amountWords(total), left + 4, wordsTop - 25, { size: 9, bold: true });

  canvas.text("Company's Bank Details", 330, wordsTop - 13, { size: 8 });
  canvas.text('Bank Name', 330, wordsTop - 24, { size: 8 });
  canvas.text(':', 405, wordsTop - 24, { size: 8 });
  canvas.text('A/c No.', 330, wordsTop - 34, { size: 8 });
  canvas.text(':', 405, wordsTop - 34, { size: 8 });
  canvas.line(320, wordsBottom, 320, wordsTop);

  const footerTop = wordsBottom;
  const footerBottom = 120;
  canvas.rect(left, footerBottom, right - left, footerTop - footerBottom);
  canvas.line(320, footerBottom, 320, footerTop);
  canvas.text('Branch & IFS Code', 330, footerTop - 11, { size: 8 });
  canvas.text(':', 405, footerTop - 11, { size: 8 });
  canvas.line(320, footerTop - 22, right, footerTop - 22);
  canvas.text(`for ${doc.vendorName.toUpperCase()}`, right - 5, footerTop - 60, { size: 8, bold: true, align: 'right' });
  canvas.text('Authorised Signatory', right - 5, footerBottom + 6, { size: 8, align: 'right' });

  canvas.text('Declaration', left + 4, footerTop - 40, { size: 8 });
  canvas.text('We declare that this invoice shows the actual price of the', left + 4, footerTop - 52, { size: 7.5 });
  canvas.text('goods described and that all particulars are true and', left + 4, footerTop - 62, { size: 7.5 });
  canvas.text('correct.', left + 4, footerTop - 72, { size: 7.5 });
  canvas.text('This is a Computer Generated Invoice', PAGE_W / 2, 104, { size: 8, align: 'center' });

  return save(`invoice-${doc.id}.pdf`, canvas.build());
}

export function periodText(start: Date, end: Date) {
  return `${longDate(start)} TO ${longDate(end)}`;
}

export function challanRange(numbers: string[]) {
  const unique = [...new Set(numbers)];
  if (!unique.length) return 'CHALLAN NO.';
  if (unique.length === 1) return `CHALLAN NO. ${unique[0]}`;
  return `CHALLAN NO. ${unique[0]} to ${unique[unique.length - 1]}`;
}
