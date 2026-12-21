// Run after npm run build. All fixtures are local and use unique IDs.
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import bcrypt from 'bcryptjs';
import { app } from '../dist/app.js';
import { prisma } from '../dist/shared/db.js';
import { login } from '../dist/modules/auth/auth.service.js';

test('item deletion requires an admin, an exact SKU and no order references', async (t) => {
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(process.env.DATABASE_URL).hostname));
  const id = randomUUID();
  const sku = 'Delete-Test-' + id;
  const userIds = [randomUUID(), randomUUID()];
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.close();
    try {
      await prisma.$transaction([
        prisma.purchaseOrder.deleteMany({ where: { id } }),
        prisma.product.deleteMany({ where: { id } }),
        prisma.itemUpload.deleteMany({ where: { id } }),
        prisma.vendor.deleteMany({ where: { id } }),
        prisma.user.deleteMany({ where: { id: { in: userIds } } }),
      ]);
    } finally {
      await prisma.$disconnect();
    }
  });
  await once(server, 'listening');

  async function session(userId, role) {
    const phone = String(randomInt(6000000000, 10000000000));
    const password = randomUUID();
    await prisma.user.create({ data: { id: userId, name: sku, phone, passwordHash: await bcrypt.hash(password, 10), role } });
    return (await login({ phone, password })).token;
  }
  const admin = await session(userIds[0], 'ADMIN');
  const buyer = await session(userIds[1], 'PURCHASE');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/products/' + id;
  async function remove(token, confirmSku, status) {
    const response = await fetch(url, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: JSON.stringify({ confirmSku }),
    });
    assert.equal(response.status, status, await response.text());
  }

  await prisma.vendor.create({ data: { id, name: sku } });
  await prisma.itemUpload.create({ data: { id, fileName: sku } });
  await prisma.product.create({ data: {
    id, sku, uploadId: id, vendors: { create: { position: 1, vendorId: id, inventory: 3 } },
  } });
  await remove(null, sku, 401);
  await remove(buyer, sku, 403);
  await remove(admin, undefined, 400);
  await remove(admin, '', 400);
  await remove(admin, sku.toLowerCase(), 400);
  await remove(admin, sku + ' ', 400);

  // Unassigned lines are still references, even when the quantity has no vendor allocation.
  await prisma.purchaseOrder.create({ data: {
    id, poNo: sku, fileName: sku, lines: { create: { id, productId: id, sku, qty: 1, unitCost: 100 } },
  } });
  await remove(admin, sku, 409);
  await assert.rejects(prisma.product.delete({ where: { id } }), { code: 'P2003' });
  await prisma.purchaseOrderLine.update({ where: { id }, data: { productId: null } });
  await prisma.purchaseOrderAllocation.create({ data: { lineId: id, productId: id, vendorId: id, qty: 1 } });
  await remove(admin, sku, 409);
  await assert.rejects(prisma.product.delete({ where: { id } }), { code: 'P2003' });
  assert.equal((await prisma.productVendor.findFirstOrThrow({ where: { productId: id } })).inventory, 3);

  await prisma.purchaseOrder.delete({ where: { id } });
  await remove(admin, sku, 200);
  await remove(admin, sku, 404);
  assert.equal(await prisma.product.count({ where: { id } }), 0);
  assert.equal(await prisma.productVendor.count({ where: { productId: id } }), 0);
  assert.equal(await prisma.vendor.count({ where: { id } }), 1);
  assert.equal(await prisma.itemUpload.count({ where: { id } }), 1);
});
