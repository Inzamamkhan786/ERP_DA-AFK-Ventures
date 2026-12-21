// Run after npm run build with: node scripts/check-sku-asins.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { groupSkuRows, missingAmazonAsin, parseSkuSheet } from '../dist/modules/products/sku-sheet.js';

const csv = (text) => parseSkuSheet(Buffer.from(text), 'items.csv');

test('requires a SKU column and skips just the rows with missing SKUs', async () => {
  await assert.rejects(csv('Item Name,ASIN\nShirt,B0SAMPLE01'), { status: 400, message: /Vendor SKU column/ });
  const result = await csv('Vendor SKU,Item Name\nA,Shirt\n,Skirt\n"   ",Dress\nB,Jeans');
  assert.deepEqual(result.items.map((item) => item.sku), ['A', 'B']);
  assert.deepEqual(result.skippedRows, [3, 4].map((rowNumber) => ({ rowNumber, sku: null, reason: 'Missing SKU.' })));
});

test('a missing ASIN column or a blank cell leaves the ASIN out of the update', async () => {
  const noColumn = await csv('Vendor SKU,Item Name\nA,Shirt');
  assert.equal(noColumn.items[0].asin, undefined);
  const { items } = await csv('SKU,ASIN\nA,B0SAMPLE01\nA,\nB,"   "\nC,   ');
  assert.deepEqual(items.map(({ asin }) => asin), ['B0SAMPLE01', undefined, undefined, undefined]);
});

test('reports original Excel row numbers after blank rows and a valid item', async () => {
  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet('SKUs');
  ws.getRow(2).values = ['Vendor SKU', 'ASIN'];
  ws.getRow(3).values = ['TEST-KURTI-S', 'B0TESTSKU001'];
  ws.getRow(5).values = [null, 'B0SAMPLE01'];
  ws.getRow(7).values = ['  ', 'B0SAMPLE02'];
  const result = await parseSkuSheet(await book.xlsx.writeBuffer(), 'items.xlsx');
  assert.equal(result.items.length, 1);
  assert.deepEqual(result.skippedRows.map((row) => row.rowNumber), [5, 7]);
});

test('accepts both ASIN headers and preserves leading zeros in both identifiers', async () => {
  const result = await csv('External Id,Merchant Suggested ASIN,ASIN\n001, 0012345678 ,\nB,, B0SAMPLE01 ');
  assert.deepEqual(result.items.map(({ sku, asin }) => [sku, asin]), [['001', '0012345678'], ['B', 'B0SAMPLE01']]);
  assert.equal(result.skippedRows.length, 0);
});

test('a bad repeated row cannot change identifiers or vendor offers from valid rows', async () => {
  const sheet = await csv([
    'SKU,Marketplace,ASIN,Vendor 1,TP 1',
    'A,Amazon,,V1,90',
    'A,Flipkart,WRONG,V1,1',
    'A,,SAVED,V2,92',
    'A,,OTHER,V3,94',
    'A,,,V4,95',
    'A,,,V5,96',
    'A,,,V6,97',
    'A,,,V7,98',
    'B,,,V1,not a price',
    'C,,,V1,70',
  ].join('\n'));
  const vendors = new Map([1, 2, 3, 4, 5, 6, 7].map((i) => ['v' + i, 'id' + i]));
  const { groups, skippedRows } = groupSkuRows(sheet, vendors, () => {});
  assert.deepEqual(skippedRows.map((r) => r.rowNumber), [3, 5, 9, 10]);
  assert.deepEqual([...groups.keys()], ['a', 'c']);
  assert.equal(groups.get('a').data.asin, 'SAVED');
  assert.deepEqual(groups.get('a').rowNumbers, [2, 4, 6, 7, 8]);
  assert.deepEqual([...groups.get('a').rates.values()], [90, 92, 95, 96, 97]);
});

test('only Amazon items require an ASIN, with the item taking priority over vendors', () => {
  assert.equal(missingAmazonAsin('  ', 'AMAZON', ['Flipkart']), true);
  assert.equal(missingAmazonAsin(null, 'Amazon.in', []), true);
  assert.equal(missingAmazonAsin(undefined, 'Flipkart', ['Amazon']), false);
  assert.equal(missingAmazonAsin('', null, ['Myntra', 'Amazon']), true);
  assert.equal(missingAmazonAsin(null, undefined, [null, 'Myntra']), false);
  assert.equal(missingAmazonAsin(undefined, undefined, []), false);
  assert.equal(missingAmazonAsin('B0SAMPLE01', 'Amazon', []), false);
});

test('blank Excel cells preserve a saved ASIN and still require one on new Amazon SKUs', async () => {
  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet('SKUs');
  ws.addRow(['SKU', 'Marketplace', 'ASIN']);
  ws.addRow(['A', 'Amazon', null]);
  ws.addRow(['B', 'Amazon', '   ']);
  ws.addRow(['C', 'Amazon', { formula: '""', result: '' }]);
  const { items } = await parseSkuSheet(await book.xlsx.writeBuffer(), 'items.xlsx');
  assert.equal(items.length, 3);
  for (const item of items) {
    assert.equal(item.asin, undefined);
    assert.equal(missingAmazonAsin(item.asin, item.row.marketplace, []), true);
    assert.equal(missingAmazonAsin(item.asin ?? 'B0SAVED001', item.row.marketplace, []), false);
  }
});
