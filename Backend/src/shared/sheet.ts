import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { badRequest } from './errors.js';

// Keep the source row number separate from user-supplied column names, even after skipping empty rows.
export const sheetRowNumber = Symbol('sheetRowNumber');
export type SheetRow = Record<string, string> & { [sheetRowNumber]: number };

const cellText = (v: ExcelJS.CellValue): string => {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue);
    if ('text' in v) return String(v.text).trim();
    if ('richText' in v) return v.richText.map((t) => t.text).join('').trim();
    return '';
  }
  return String(v).trim();
};

/** Parses the first sheet of an xlsx/csv buffer. First non-empty row is the header; keys are lower-cased. */
export async function parseSheet(buffer: Buffer, fileName: string, csvOptions?: Partial<ExcelJS.CsvReadOptions>): Promise<SheetRow[]> {
  const wb = new ExcelJS.Workbook();
  try {
    if (/\.csv$/i.test(fileName)) await wb.csv.read(Readable.from(buffer), csvOptions);
    else await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    throw badRequest('Could not read this file. Please upload a valid .xlsx or .csv');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw badRequest('The file has no sheets');

  let headers: string[] | null = null;
  const rows: SheetRow[] = [];
  ws.eachRow((row) => {
    const vals = (row.values as ExcelJS.CellValue[]).slice(1).map(cellText);
    if (!vals.some(Boolean)) return;
    if (!headers) {
      headers = vals.map((h) => h.toLowerCase());
      return;
    }
    const out: SheetRow = { [sheetRowNumber]: row.number };
    headers.forEach((h, i) => {
      if (h && !(h in out)) out[h] = vals[i] ?? '';
    });
    rows.push(out);
  });
  if (!headers) throw badRequest('The file is empty');
  return rows;
}

/** First non-empty value among the given (lower-case) column names. */
export const pick = (row: SheetRow, ...names: string[]) => {
  for (const n of names) if (row[n]) return row[n];
  return '';
};

/** Date from a sheet cell: yyyy-mm-dd, mm/dd/yyyy (as marketplace sheets write it; day first if the first number can't be a month), or dd-mm-yyyy. Null when it isn't a real date. */
export const parseDate = (input: string): Date | null => {
  const text = input.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  const dash = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(text);
  const [y, m, d] = iso
    ? [+iso[1]!, +iso[2]!, +iso[3]!]
    : slash
      ? +slash[1]! > 12
        ? [+slash[3]!, +slash[2]!, +slash[1]!]
        : [+slash[3]!, +slash[1]!, +slash[2]!]
      : dash
        ? [+dash[3]!, +dash[2]!, +dash[1]!]
        : [];
  if (!y || !m || !d) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  // reject overflow such as 31 Feb, which Date would roll into March
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date : null;
};

export const num = (s: string) => {
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
