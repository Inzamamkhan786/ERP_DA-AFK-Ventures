import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from './db.js';

type Db = typeof prisma | Prisma.TransactionClient;

/** Whether Pre Purchase Orders are in use. Missing settings row means the original flow stays on. */
export async function ppoEnabled(db: Db = prisma): Promise<boolean> {
  const row = await db.appSetting.findUnique({ where: { id: 'default' }, select: { ppoEnabled: true } });
  return row?.ppoEnabled ?? true;
}

export async function savePpoEnabled(enabled: boolean) {
  return prisma.appSetting.upsert({
    where: { id: 'default' },
    create: { id: 'default', ppoEnabled: enabled },
    update: { ppoEnabled: enabled },
  });
}
