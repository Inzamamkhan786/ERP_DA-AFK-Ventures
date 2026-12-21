// After npm run build, run with node scripts/check-partial-sku-import.mjs against a local database.
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import bcrypt from 'bcryptjs';
import ExcelJS from 'exceljs';
import { app } from '../dist/app.js';
import { prisma } from '../dist/shared/db.js';
import { login } from '../dist/modules/auth/auth.service.js';

test('bulk import commits valid SKUs, preserves rejected items and counts skipped source rows', async (t) => {
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(process.env.DATABASE_URL).hostname));
  const id = randomUUID();
  const name = 'Import-' + id;
  const market = 'Amazon ' + id;
  const existing = name + '-EXISTING';
  const linked = name + '-LINKED';
  const added = name + '-NEW';
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.close();
    try {
      await prisma.$transaction([
        prisma.purchaseOrder.deleteMany({ where: { id } }),
        prisma.product.deleteMany({ where: { sku: { startsWith: name } } }),
        prisma.itemUpload.deleteMany({ where: { createdById: id } }),
        prisma.vendor.deleteMany({ where: { id: { in: [id, id + '-2'] } } }),
        prisma.marketplace.deleteMany({ where: { id } }),
        prisma.user.deleteMany({ where: { id } }),
      ]);
    } finally {
      await prisma.$disconnect();
    }
  });
  await once(server, 'listening');
  const phone = String(randomInt(6000000000, 10000000000));
  const password = randomUUID();
  await prisma.user.create({ data: { id, name, phone, passwordHash: await bcrypt.hash(password, 10), role: 'PURCHASE' } });
  const { token } = await login({ phone, password });
  await prisma.marketplace.create({ data: { id, name: market } });
  await prisma.vendor.createMany({ data: [{ id, name }, { id: id + '-2', name: name + '-2' }] });
  await prisma.product.create({ data: { sku: existing, name: 'Old', marketplace: market, asin: 'B0SAVED001' } });
  await prisma.product.create({ data: { id, sku: linked, name: 'Protected', vendors: { create: { vendorId: id, position: 1 } } } });
  await prisma.purchaseOrder.create({ data: {
    id, poNo: name, fileName: name, lines: { create: { id, productId: id, sku: linked, qty: 1, unitCost: 99 } },
  } });
  await prisma.purchaseOrderAllocation.create({ data: { lineId: id, productId: id, vendorId: id, qty: 1 } });

  async function upload(rows, status) {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('SKUs');
    sheet.addRow(['Vendor SKU', 'Item Name', 'Marketplace', 'ASIN', 'Vendor 1', 'TP 1']);
    rows.forEach((row) => sheet.addRow(row));
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/products/import?filename=' + name + '.xlsx', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
      body: await book.xlsx.writeBuffer(),
    });
    const result = await response.json();
    assert.equal(response.status, status, result.error);
    return result;
  }
  const bad = [
    [linked, 'Must roll back', null, null, name + '-2', 45],
    [name + '-AMZ', 'Missing ASIN', market],
    [name + '-AMZ', 'Repeated', null, null, name, 42],
    [null, 'Missing SKU'],
    [name + '-MARKET', 'Bad option', name + '-UNKNOWN'],
  ];
  const none = await upload(bad, 400);
  assert.equal(none.skipped, 5);
  assert.equal(await prisma.itemUpload.count({ where: { createdById: id } }), 0);

  const result = await upload([[existing, 'Updated'], ...bad, [added, 'New', market, null, name, 55],
    [added, null, null, 'B0VALID001', name + '-2', 56]], 200);
  assert.deepEqual([result.created, result.updated, result.importedRows, result.skipped], [1, 1, 3, 5]);
  assert.deepEqual(result.skippedRows.map((r) => r.rowNumber), [3, 4, 5, 6, 7]);
  assert.match(result.skippedRows[0].reason, /allocations/);
  assert.match(result.skippedRows[1].reason, /ASIN/);
  assert.match(result.skippedRows[3].reason, /Missing SKU/);
  const history = await prisma.itemUpload.findUniqueOrThrow({ where: { id: result.uploadId }, include: { items: true } });
  assert.deepEqual([history.created, history.updated, history.skipped, history.items.length], [1, 1, 5, 2]);
  assert.equal(history.items.find((p) => p.sku === existing).asin, 'B0SAVED001');
  assert.equal(history.items.find((p) => p.sku === existing).name, 'Updated');
  assert.equal(await prisma.productVendor.count({ where: { product: { sku: added } } }), 2);
  const protectedItem = await prisma.product.findUniqueOrThrow({ where: { id }, include: { vendors: true } });
  assert.equal(protectedItem.name, 'Protected');
  assert.equal(protectedItem.uploadId, null);
  assert.equal(protectedItem.vendors[0].vendorId, id);
  assert.equal(await prisma.product.count({ where: { sku: { startsWith: name } } }), 3);
});
