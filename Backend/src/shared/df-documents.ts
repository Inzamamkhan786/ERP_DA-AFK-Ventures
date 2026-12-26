import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { deflateSync, inflateSync } from 'node:zlib';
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

interface PdfImage {
  width: number;
  height: number;
  data: Buffer;
  filter: 'DCTDecode' | 'FlateDecode';
  /** EXIF orientation stored by phone cameras, from 1 to 8. */
  orientation?: number;
}

/** Reads the EXIF orientation tag from a JPEG, which tells viewers how to turn a phone photo upright. */
function jpegOrientation(buffer: Buffer) {
  let offset = 2;
  while (offset + 4 < buffer.length) {
    if (buffer[offset] !== 0xff) { offset += 1; continue; }
    const marker = buffer[offset + 1]!;
    if (marker === 0xda || marker === 0xd9) break;
    const length = buffer.readUInt16BE(offset + 2);
    if (marker === 0xe1 && buffer.toString('latin1', offset + 4, offset + 10) === 'Exif\0\0') {
      const tiff = offset + 10;
      if (tiff + 8 > buffer.length) return 1;
      const little = buffer.toString('latin1', tiff, tiff + 2) === 'II';
      const u16 = (at: number) => (little ? buffer.readUInt16LE(at) : buffer.readUInt16BE(at));
      const u32 = (at: number) => (little ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at));
      const ifd = tiff + u32(tiff + 4);
      if (ifd + 2 > buffer.length) return 1;
      const count = u16(ifd);
      for (let i = 0; i < count; i += 1) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > buffer.length) break;
        if (u16(entry) === 0x0112) {
          const value = u16(entry + 8);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    if (length < 2) break;
    offset += 2 + length;
  }
  return 1;
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decodes an 8-bit PNG into RGB pixels on a white background. */
function decodePng(buffer: Buffer): PdfImage | null {
  if (buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504e47) return null;
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Buffer | null = null;
  let transparency: Buffer | null = null;
  const idat: Buffer[] = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
    } else if (type === 'PLTE') palette = Buffer.from(data);
    else if (type === 'tRNS') transparency = Buffer.from(data);
    else if (type === 'IDAT') idat.push(Buffer.from(data));
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (!width || !height || bitDepth !== 8 || interlace !== 0) return null;
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!channels || (colorType === 3 && !palette)) return null;

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    const rowStart = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[rowStart + x]!;
      const left = x >= channels ? pixels[y * stride + x - channels]! : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x]! : 0;
      const upLeft = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels]! : 0;
      let decoded = value;
      if (filter === 1) decoded = value + left;
      else if (filter === 2) decoded = value + up;
      else if (filter === 3) decoded = value + Math.floor((left + up) / 2);
      else if (filter === 4) decoded = value + paeth(left, up, upLeft);
      pixels[y * stride + x] = decoded & 0xff;
    }
  }

  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 255;
    const p = i * channels;
    if (colorType === 0) r = g = b = pixels[p]!;
    else if (colorType === 2) { r = pixels[p]!; g = pixels[p + 1]!; b = pixels[p + 2]!; }
    else if (colorType === 3) {
      const index = pixels[p]!;
      r = palette![index * 3]!;
      g = palette![index * 3 + 1]!;
      b = palette![index * 3 + 2]!;
      if (transparency && index < transparency.length) a = transparency[index]!;
    } else if (colorType === 4) { r = g = b = pixels[p]!; a = pixels[p + 1]!; }
    else { r = pixels[p]!; g = pixels[p + 1]!; b = pixels[p + 2]!; a = pixels[p + 3]!; }
    const blend = (channel: number) => Math.round((channel * a + 255 * (255 - a)) / 255);
    rgb[i * 3] = blend(r);
    rgb[i * 3 + 1] = blend(g);
    rgb[i * 3 + 2] = blend(b);
  }
  return { width, height, data: deflateSync(rgb), filter: 'FlateDecode' };
}

async function loadImage(file: string): Promise<PdfImage | null> {
  try {
    const buffer = await readFile(file);
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) { offset += 1; continue; }
        const marker = buffer[offset + 1]!;
        const length = buffer.readUInt16BE(offset + 2);
        if (marker >= 0xc0 && marker <= 0xc3) {
          return {
            height: buffer.readUInt16BE(offset + 5),
            width: buffer.readUInt16BE(offset + 7),
            data: buffer,
            filter: 'DCTDecode',
            orientation: jpegOrientation(buffer),
          };
        }
        offset += 2 + length;
      }
      return null;
    }
    return decodePng(buffer);
  } catch {
    return null;
  }
}

/** True when an uploaded PNG or JPG can be drawn on the challan. */
export async function canReadChallanImage(file: string) {
  const image = await loadImage(file);
  return Boolean(image && image.width >= 16 && image.height >= 16);
}

/** Width and height of an image as it appears after applying its EXIF orientation. */
function displayedSize(image: PdfImage) {
  const orientation = image.orientation ?? 1;
  return orientation >= 5
    ? { width: image.height, height: image.width }
    : { width: image.width, height: image.height };
}

/** PDF transform that places an image in the box (x, y, width, height) and applies its EXIF orientation. */
function orientationMatrix(orientation: number, x: number, y: number, width: number, height: number): [number, number, number, number, number, number] {
  switch (orientation) {
    case 2: return [-width, 0, 0, height, x + width, y];
    case 3: return [-width, 0, 0, -height, x + width, y + height];
    case 4: return [width, 0, 0, -height, x, y + height];
    case 5: return [0, height, width, 0, x, y];
    case 6: return [0, -height, width, 0, x, y + height];
    case 7: return [0, -height, -width, 0, x + width, y + height];
    case 8: return [0, height, -width, 0, x + width, y];
    default: return [width, 0, 0, height, x, y];
  }
}

class Canvas {
  pages: string[][] = [[]];
  images: PdfImage[] = [];

  image(image: PdfImage, x: number, y: number, width: number, height: number) {
    this.images.push(image);
    const name = `Im${this.images.length}`;
    // width and height are the size on the page after the photo is turned upright.
    const [a, b, c, d, e, f] = orientationMatrix(image.orientation ?? 1, x, y, width, height);
    this.page.push(`q ${[a, b, c, d, e, f].map((value) => value.toFixed(2)).join(' ')} cm /${name} Do Q`);
    return name;
  }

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

  fillGray(x: number, y: number, w: number, h: number, level: number) {
    this.page.push(`${level} g ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f 0 g`);
  }

  /** Text in white, for use on a dark fill. */
  whiteText(value: string, x: number, y: number, options: { size?: number; bold?: boolean; align?: Align } = {}) {
    this.page.push('1 g');
    this.text(value, x, y, options);
    this.page.push('0 g');
  }

  fillWhite(x: number, y: number, w: number, h: number) {
    this.page.push(`1 1 1 rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f 0 0 0 rg`);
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

    const imageStart = objects.length + 1;
    const xobjects = this.images.map((_, index) => `/Im${index + 1} ${imageStart + index} 0 R`).join(' ');
    if (xobjects) {
      for (let i = 0; i < pageCount; i += 1) {
        const pageObject = 3 + i * 2;
        objects[pageObject - 1] = objects[pageObject - 1]!.replace('/Font <<', `/XObject << ${xobjects} >> /Font <<`);
      }
    }
    this.images.forEach((image) => {
      const content = image.data.toString('latin1');
      objects.push(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${image.filter} /Length ${image.data.length} >>\nstream\n${content}\nendstream`);
    });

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
  address?: string | null;
  /** Prints the vendor's address in the Address row instead of the AFK warehouse. */
  selfShipped: boolean;
  phone?: string | null;
  sealFile?: string | null;
  signatureFile?: string | null;
  lines: { masterSku: string; asin: string | null; qty: number; rate: number; amount: number }[];
  gstPercent: number;
}

/** Vendor details taken from the challan formats shared for Self-Shipped Direct Fulfilment. */
const CHALLAN_VENDOR_DETAILS: Record<string, { name?: string; gstin: string; address: string[] }> = {
  kaaheera: {
    gstin: '08AWZPK8072B1Z1',
    address: [
      'Plot No. 4-5, New Sanganer Road, Vishnu vihar, Kalyanpura, Near ricco Kanta, Mansarovar,',
      'Jaipur, Jaipur Rural, Rajasthan, 302020',
    ],
  },
  krishnam: {
    name: 'KRISHNAM INTERNATIONAL',
    gstin: '08BGWPG5463Q1ZC',
    address: ['2nd Floor, Plot No. 11, Manu Vihar, Road Number 16, Vishwakarma Industrial Area, Rajasthan, Jaipur-302013'],
  },
};

const plainAmount = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 2 });

/** Delivery challan in the layout of the "DF Challn" sheet: vendor header, M/s DA AFK, item table and totals. */
export async function writeChallanPdf(doc: ChallanDocument) {
  const canvas = new Canvas();
  const key = doc.vendorName.toLowerCase().replace(/[^a-z0-9]/g, '');
  const details = CHALLAN_VENDOR_DETAILS[key];
  const vendorName = details?.name ?? doc.vendorName;
  const gstin = doc.gstin || details?.gstin || '';
  const pieces = doc.lines.reduce((sum, line) => sum + line.qty, 0);
  const taxable = round2(doc.lines.reduce((sum, line) => sum + line.amount, 0));
  const gst = round2((taxable * doc.gstPercent) / 100);
  const loadedSeal = doc.sealFile ? await loadImage(doc.sealFile) : null;
  const loadedSignature = doc.signatureFile ? await loadImage(doc.signatureFile) : null;
  // A placeholder image of a few pixels would only print as a coloured block.
  const usable = (image: PdfImage | null) => (image && image.width >= 16 && image.height >= 16 ? image : null);
  const seal = usable(loadedSeal);
  const signature = usable(loadedSignature);

  const left = 40;
  const right = 555;
  const width = right - left;
  const top = 805;
  const pageBottom = 40;
  const rowH = 16;
  // Column edges, in the proportions of the sheet: S. No., Particular, ASIN, Total Pcs, Rate, Amount.
  const edges = [0, 0.11, 0.375, 0.55, 0.70, 0.85, 1].map((fraction) => left + width * fraction);
  const [c0, c1, c2, c3, c4, c5, c6] = edges as [number, number, number, number, number, number, number];
  const centre = (from: number, to: number) => (from + to) / 2;
  const bold = { size: 8.5, bold: true };
  const plain = { size: 8 };
  let y = top;
  let pageTop = top;

  const columns = (height: number) => {
    canvas.rect(left, y - height, width, height);
    for (const x of edges.slice(1, -1)) canvas.line(x, y - height, x, y);
  };
  const fitSize = (value: string, room: number, size: number, isBold: boolean) =>
    Math.min(size, (size * room) / Math.max(textWidth(value, size, isBold), 1));
  const cell = (value: string, from: number, to: number, baseline: number, options: { size: number; bold?: boolean }) =>
    canvas.text(value, centre(from, to), baseline, { ...options, size: fitSize(value, to - from - 6, options.size, !!options.bold), align: 'center' });

  const tableHeader = () => {
    columns(rowH);
    ['S. No.', 'Particular', 'ASIN', 'Total Pcs', 'Rate', 'Amount'].forEach((title, i) => cell(title, edges[i]!, edges[i + 1]!, y - rowH + 5, bold));
    y -= rowH;
  };
  const closePage = () => canvas.rect(left, y, width, pageTop - y);

  // GSTIN and the document title.
  canvas.rect(left, y - rowH, width, rowH);
  canvas.text(`GST : ${gstin}`, c0 + 4, y - rowH + 5, bold);
  canvas.fillGray(c2, y - rowH, c4 - c2, rowH, 0.3);
  canvas.whiteText('Delivery Challan', centre(c2, c4), y - rowH + 5, { ...bold, align: 'center' });
  y -= rowH;

  // Vendor name and address.
  // The address saved on the vendor wins; long ones wrap to the space they are printed in.
  const vendorAddress = doc.address?.trim() ? doc.address.trim().split(/\r?\n/) : details?.address ?? [];
  const wrap = (entries: string[], room: number, isBold: boolean) =>
    entries.flatMap((entry) => entry.trim().split(/\s+/).reduce<string[]>((rows, word) => {
      const last = rows[rows.length - 1];
      if (last && textWidth(`${last} ${word}`, 8, isBold) <= room) rows[rows.length - 1] = `${last} ${word}`;
      else rows.push(word);
      return rows;
    }, []));
  const address = wrap(vendorAddress, width - 40, true);
  const nameBlock = 30 + Math.max(address.length, 1) * 11 + 6;
  canvas.rect(left, y - nameBlock, width, nameBlock);
  cell(vendorName.toUpperCase(), left, right, y - 23, { size: 20, bold: true });
  address.forEach((line, i) => cell(line, left, right, y - 36 - i * 11, { size: 8, bold: true }));
  y -= nameBlock;

  // Buyer on the left, challan details on the right.
  // Self-Shipped goods leave from the vendor; Centralised goods come to the AFK warehouse.
  const partyAddress = doc.selfShipped ? wrap(vendorAddress, c3 - c1 - 12, false) : ['Kusum Vihar, Vatika Road, Jaipur'];
  const parties: [string, string[], string, string][] = [
    ['M/s.', ['DA AFK VENTURES PVT LTD'], 'Challan No.', doc.number],
    ['Address', partyAddress, 'Date', challanDate(doc.challanDate).replace('Sept', 'Sep')],
    ['Ref. By', [], 'LR No.', ''],
    ['Trans.', [], 'Brand Name', doc.brand ?? ''],
  ];
  for (const [leftLabel, leftLines, rightLabel, rightValue] of parties) {
    const height = Math.max(rowH, leftLines.length * 10 + 6);
    const first = y - 11;
    canvas.rect(left, y - height, width, height);
    canvas.line(c3, y - height, c3, y);
    canvas.text(leftLabel, c0 + 4, first, bold);
    canvas.text(':', c1, first, bold);
    leftLines.forEach((line, i) => cell(line, c1 + 4, c3, first - i * 10, plain));
    canvas.text(rightLabel, c3 + 4, first, bold);
    canvas.text(':', c4 - 6, first, bold);
    cell(rightValue, c4, right, first, plain);
    y -= height;
  }

  // Items. A long challan continues on the next page under the same column titles.
  tableHeader();
  doc.lines.forEach((line, index) => {
    if (y - rowH < pageBottom) {
      closePage();
      canvas.newPage();
      y = pageTop = top;
      tableHeader();
    }
    columns(rowH);
    const baseline = y - rowH + 5;
    [String(index + 1), line.masterSku, line.asin ?? '', String(line.qty), plainAmount(line.rate), plainAmount(line.amount)]
      .forEach((value, i) => cell(value, edges[i]!, edges[i + 1]!, baseline, plain));
    y -= rowH;
  });

  // Totals and signatures stay together on one page.
  const signRows = 6;
  if (y - rowH * (5 + signRows) < pageBottom) {
    closePage();
    canvas.newPage();
    y = pageTop = top;
  }
  columns(rowH);
  canvas.fillGray(c4 + 0.3, y - rowH + 0.3, c5 - c4 - 0.6, rowH - 0.6, 0.55);
  cell('Total', c1, c2, y - rowH + 5, bold);
  cell(String(pieces), c3, c4, y - rowH + 5, bold);
  y -= rowH;
  for (const [label, value] of [['Taxable Value', taxable], ['GST', gst], ['Total Value', round2(taxable + gst)]] as const) {
    canvas.rect(left, y - rowH, width, rowH);
    for (const x of [c1, c2, c3, c5]) canvas.line(x, y - rowH, x, y);
    cell(label, c3, c5, y - rowH + 5, bold);
    cell(plainAmount(value), c5, c6, y - rowH + 5, bold);
    y -= rowH;
  }

  // "For <vendor>" with the seal or signature under it, and the receiver's signature at the bottom left.
  y -= rowH;
  canvas.text('For :', c4 - 6, y - rowH + 5, { ...plain, align: 'right' });
  cell(vendorName, c4, right, y - rowH + 5, { size: 10, bold: true });
  y -= rowH;
  const areaH = rowH * (signRows - 2);
  const fit = (image: PdfImage, boxW: number, boxH: number) => {
    const size = displayedSize(image);
    const scale = Math.min(boxW / size.width, boxH / size.height);
    return { width: size.width * scale, height: size.height * scale };
  };
  const stamps = [signature, seal].filter((image): image is PdfImage => image !== null);
  const boxW = (right - c3) / Math.max(stamps.length, 1);
  stamps.forEach((image, i) => {
    const size = fit(image, boxW - 8, areaH - 4);
    canvas.image(image, c3 + boxW * i + (boxW - size.width) / 2, y - areaH + (areaH - size.height) / 2, size.width, size.height);
  });
  y -= areaH;
  canvas.text("Receiver's Sign", c0 + 4, y - rowH + 5, bold);
  y -= rowH;
  closePage();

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
