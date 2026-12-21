import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import * as controller from './auth.controller.js';
import * as service from './auth.service.js';
import { changePasswordSchema, loginSchema, registerSchema } from './auth.schema.js';

export const authRouter = Router();

/** Open only while there are no users (creates the first admin); afterwards admin-only. */
const registerGuard = asyncHandler(async (req, res, next) => {
  if (!(await service.hasUsers())) {
    res.locals.firstUser = true;
    return next();
  }
  requireAuth(req, res, (err?: unknown) => {
    if (err) return next(err);
    requireRole('ADMIN')(req, res, next);
  });
});

authRouter.get(
  '/status',
  asyncHandler(async (_req, res) => {
    res.json({ hasUsers: await service.hasUsers() });
  }),
);
authRouter.post('/register', validate(registerSchema), registerGuard, asyncHandler(controller.register));
authRouter.post('/login', validate(loginSchema), asyncHandler(controller.login));
authRouter.get('/me', requireAuth, asyncHandler(controller.me));
/** Sidebar pages an admin can hide for themselves. Settings is not here, so it can always be reached to undo this. */
const HIDEABLE_PAGES = ['overview', 'items', 'master-skus', 'sales-orders', 'pre-purchase-orders', 'purchase-orders', 'dispatches', 'grn-shortages', 'outwards', 'warehouse-stock', 'payments', 'vendors', 'config'] as const;
const hiddenNavSchema = z.object({ hidden: z.array(z.enum(HIDEABLE_PAGES)).max(HIDEABLE_PAGES.length) });

/** Save which sidebar pages the signed-in admin wants hidden. */
authRouter.put(
  '/me/hidden-nav',
  requireAuth,
  requireRole('ADMIN'),
  validate(hiddenNavSchema),
  asyncHandler(async (req, res) => {
    const { hidden } = req.body as z.infer<typeof hiddenNavSchema>;
    const user = await prisma.user.update({ where: { id: req.user!.id }, data: { hiddenNav: [...new Set(hidden)] } });
    res.json({ user: service.toPublicUser(user) });
  }),
);

authRouter.post(
  '/change-password',
  requireAuth,
  validate(changePasswordSchema),
  asyncHandler(controller.changePassword),
);
