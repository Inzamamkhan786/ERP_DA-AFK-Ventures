import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';
import { toPublicUser } from '../auth/auth.service.js';

export const usersRouter = Router();

usersRouter.use(requireAuth, requireRole('ADMIN'));

const updateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  role: z.enum(['ADMIN', 'SALES', 'PURCHASE', 'WAREHOUSE', 'ACCOUNTS']).optional(),
  isActive: z.boolean().optional(),
});

usersRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    // vendor logins are managed on the Vendors page
    const users = await prisma.user.findMany({ where: { role: { not: 'VENDOR' } }, orderBy: { createdAt: 'asc' } });
    res.json({ users: users.map(toPublicUser) });
  }),
);

usersRouter.patch(
  '/:id',
  validate(updateSchema),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    if (id === req.user?.id && (req.body.isActive === false || req.body.role)) {
      throw badRequest('You cannot change your own role or deactivate yourself');
    }
    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) throw notFound('User not found');
    if (existing.role === 'VENDOR') throw badRequest('Vendor logins are managed on the Vendors page');
    const user = await prisma.user.update({ where: { id }, data: req.body });
    res.json({ user: toPublicUser(user) });
  }),
);
