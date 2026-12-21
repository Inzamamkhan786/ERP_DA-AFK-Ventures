import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { badRequest, forbidden } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole } from '../../shared/middleware.js';
import { ranges, vendorAnalytics } from './vendor-analytics.service.js';

export const vendorAnalyticsRouter = Router();

const rangeSchema = z.enum(ranges).default('30D');

vendorAnalyticsRouter.get('/', requireAuth, requireRole('VENDOR'), asyncHandler(async (req, res) => {
  const range = rangeSchema.safeParse(req.query.range);
  if (!range.success) throw badRequest('Choose a range of 7D, 30D, 90D or 1Y');

  const vendorId = req.user?.vendorId;
  if (!vendorId) throw forbidden('This account is not linked to a vendor');

  const vendor = await prisma.vendor.findUnique({ where: { id: vendorId }, select: { name: true, isActive: true } });
  if (!vendor?.isActive) throw forbidden('This vendor is inactive');

  const analytics = await vendorAnalytics(vendorId, range.data);
  res.set('Cache-Control', 'private, no-store').json({ vendor: { name: vendor.name }, ...analytics });
}));
