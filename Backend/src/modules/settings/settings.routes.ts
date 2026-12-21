import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { settleWithoutPpo } from '../../shared/order-flow.js';
import { ppoEnabled, savePpoEnabled } from '../../shared/settings.js';

export const settingsRouter = Router();
settingsRouter.use(requireAuth);

settingsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json({ ppoEnabled: await ppoEnabled() });
  }),
);

const saveSchema = z.object({ ppoEnabled: z.boolean() });

/** Admin turns Pre Purchase Orders on or off for the whole company. */
settingsRouter.put(
  '/',
  requireRole('ADMIN'),
  validate(saveSchema),
  asyncHandler(async (req, res) => {
    const { ppoEnabled: enabled } = req.body as z.infer<typeof saveSchema>;
    await savePpoEnabled(enabled);
    if (!enabled) {
      const open = await prisma.purchaseOrder.findMany({ where: { status: 'UNCONFIRMED' }, select: { id: true } });
      for (const order of open) {
        await prisma.$transaction((tx) => settleWithoutPpo(tx, order.id, req.user!.id));
      }
    }
    res.json({ ppoEnabled: enabled });
  }),
);
