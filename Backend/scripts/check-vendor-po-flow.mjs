import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { app } from '../dist/app.js';
import { prisma } from '../dist/shared/db.js';

const suffix = Date.now().toString(36);
const sku = `FLOW-${suffix}-M`;
const asin = `B0FLOW${suffix.toUpperCase()}`;
const poNo = `FLOW-${suffix}`;
const vendorNames = ['A', 'B', 'C'].map((letter) => `Flow Test ${letter} ${suffix}`);
const phoneBase = 9000000000 + Number(Date.now() % 900000000);
const password = 'FlowTestOnly123!';
const vendorIds = [];
const userIds = [];
const productIds = [];
const uploadIds = [];
let poId;
let server;

async function request(path, { token, method = 'GET', body, raw } = {}) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(raw ? { 'Content-Type': 'application/octet-stream' } : {}),
    },
    body: body ? JSON.stringify(body) : raw,
  });
  return { status: response.status, data: await response.json() };
}

try {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const admin = await prisma.user.create({ data: {
    name: `Flow Admin ${suffix}`, phone: String(phoneBase), passwordHash: await bcrypt.hash(password, 10), role: 'ADMIN',
  } });
  userIds.push(admin.id);
  for (const name of vendorNames) {
    const vendor = await prisma.vendor.create({ data: { name } });
    vendorIds.push(vendor.id);
  }
  const adminLogin = await request('/auth/login', { method: 'POST', body: { phone: admin.phone, password } });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;
  const vendorTokens = [];
  for (const [index, vendorId] of vendorIds.entries()) {
    const phone = String(phoneBase + index + 1);
    const registered = await request('/auth/register', { token: adminToken, method: 'POST', body: {
      name: `Flow Vendor ${index}`, phone, password, role: 'VENDOR', vendorId,
    } });
    assert.equal(registered.status, 201, JSON.stringify(registered.data));
    userIds.push(registered.data.user.id);
    const login = await request('/auth/login', { method: 'POST', body: { phone, password } });
    assert.equal(login.status, 200);
    vendorTokens.push(login.data.token);
  }

  const masterCsv = [
    'Vendor SKU,Item Name,ASIN,AFK TP (without GST),Wh Name,Wh TP (without GST)',
    `${sku},Flow test item,${asin},235,${vendorNames[0]},198`,
    `${sku},Flow test item,${asin},235,${vendorNames[1]},211`,
    `${sku},Flow test item,${asin},235,${vendorNames[2]},213`,
  ].join('\n');
  const imported = await request('/products/import?filename=flow.csv', { token: adminToken, method: 'POST', raw: masterCsv });
  assert.equal(imported.status, 200, JSON.stringify(imported.data));
  assert.equal(imported.data.created, 1);
  const products = await request(`/products?q=${encodeURIComponent(sku)}`, { token: adminToken });
  const product = products.data.products.find((p) => p.sku === sku);
  assert.ok(product);
  assert.equal(product.vendors.length, 3);
  assert.ok(product.vendors.every((v) => v.inventory === 0 && v.stockReportedAt === null));
  productIds.push(product.id);
  uploadIds.push(product.uploadId);

  for (const [index, inventory] of [60, 38, 20].entries()) {
    const stockPage = await request('/vendor-stock', { token: vendorTokens[index] });
    assert.equal(stockPage.status, 200);
    assert.equal(stockPage.data.total, 1);
    assert.equal(stockPage.data.items[0].sku, sku);
    const saved = await request(`/vendor-stock/${product.id}`, { token: vendorTokens[index], method: 'PATCH', body: { inventory, expectedInventory: 0 } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.stock.inventory, inventory);
  }

  const edit = await request(`/products/${product.id}`, { token: adminToken, method: 'PATCH', body: {
    vendors: vendorIds.map((vendorId, index) => ({ vendorId, whRate: [198, 211, 213][index] })),
  } });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  assert.deepEqual(edit.data.product.vendors.map((v) => v.inventory), [60, 38, 20]);

  const other = await request('/products', { token: adminToken, method: 'POST', body: {
    sku: `${sku}-OTHER`, name: 'Other vendor item', vendors: [{ vendorId: vendorIds[1], whRate: 100 }],
  } });
  assert.equal(other.status, 201, JSON.stringify(other.data));
  productIds.push(other.data.product.id);
  uploadIds.push(other.data.product.uploadId);
  const denied = await request(`/vendor-stock/${other.data.product.id}`, { token: vendorTokens[0], method: 'PATCH', body: { inventory: 5, expectedInventory: 0 } });
  assert.equal(denied.status, 404);
  const hidden = await request('/products', { token: vendorTokens[0] });
  assert.equal(hidden.status, 403);

  const poCsv = ['External Id,ASIN,Quantity Requested,Unit Cost', `${sku},${asin},100,235`, `${sku},${asin},25,235`].join('\n');
  const uploaded = await request(`/purchase-orders/import?filename=flow.csv&poNo=${poNo}`, { token: adminToken, method: 'POST', raw: poCsv });
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data));
  poId = uploaded.data.id;
  assert.equal(uploaded.data.shortLines, 1);
  assert.equal(uploaded.data.unmatchedLines, 0);
  const detail = await request(`/purchase-orders/${poId}`, { token: adminToken });
  const first = detail.data.purchaseOrder.lines.find((line) => line.qty === 100);
  const second = detail.data.purchaseOrder.lines.find((line) => line.qty === 25);
  assert.deepEqual(first.allocations.map((a) => a.qty), [60, 38, 2]);
  assert.deepEqual(second.allocations.map((a) => a.qty), [18]);
  assert.deepEqual((await prisma.productVendor.findMany({ where: { productId: product.id }, orderBy: { position: 'asc' } })).map((v) => v.inventory), [0, 0, 0]);
  const deleted = await request(`/purchase-orders/${poId}`, { token: adminToken, method: 'DELETE' });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
  poId = undefined;
  assert.deepEqual((await prisma.productVendor.findMany({ where: { productId: product.id }, orderBy: { position: 'asc' } })).map((v) => v.inventory), [60, 38, 20]);
  console.log('PASS: duplicate-SKU import, vendor-scoped stock reports, preserved stock on edit, PO split, shortfall, and stock restoration.');
} finally {
  if (poId) {
    const allocations = await prisma.purchaseOrderAllocation.findMany({ where: { line: { poId } } });
    await prisma.$transaction([
      ...allocations.map((a) => prisma.productVendor.updateMany({ where: { productId: a.productId, vendorId: a.vendorId }, data: { inventory: { increment: a.qty } } })),
      prisma.purchaseOrder.delete({ where: { id: poId } }),
    ]).catch(() => {});
  }
  if (productIds.length) await prisma.product.deleteMany({ where: { id: { in: productIds } } });
  if (uploadIds.length) await prisma.itemUpload.deleteMany({ where: { id: { in: uploadIds.filter(Boolean) } } });
  if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  if (vendorIds.length) await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
  await prisma.$disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
}
