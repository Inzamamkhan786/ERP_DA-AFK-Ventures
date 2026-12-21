import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../shared/db.js';
import { conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, requireAuth, requireRole, validate } from '../../shared/middleware.js';

interface Row {
  id: string;
  name: string;
  isActive: boolean;
}

interface Delegate {
  findMany(args: object): Promise<Row[]>;
  findUnique(args: object): Promise<Row | null>;
  findFirst(args: object): Promise<Row | null>;
  create(args: object): Promise<Row>;
  update(args: object): Promise<Row>;
}

const schema = z.object({
  name: z.string().trim().min(1).max(120),
  isActive: z.boolean().optional(),
});

function lookupRouter(delegate: Delegate, label: string, counts: { vendors?: true; products?: true } = { vendors: true }) {
  const router = Router();
  router.use(requireAuth, requireRole('ADMIN', 'SALES', 'PURCHASE', 'ACCOUNTS'));

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      res.json({ items: await delegate.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: counts } } }) });
    }),
  );

  router.post(
    '/',
    requireRole('ADMIN'),
    validate(schema),
    asyncHandler(async (req, res) => {
      if (await delegate.findFirst({ where: { name: { equals: req.body.name, mode: 'insensitive' } } })) throw conflict(`${label} already exists`);
      res.status(201).json({ item: await delegate.create({ data: req.body }) });
    }),
  );

  router.patch(
    '/:id',
    requireRole('ADMIN'),
    validate(schema.partial()),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      if (!(await delegate.findUnique({ where: { id } }))) throw notFound(`${label} not found`);
      if (req.body.name && (await delegate.findFirst({ where: { name: { equals: req.body.name, mode: 'insensitive' }, NOT: { id } } }))) {
        throw conflict(`${label} already exists`);
      }
      res.json({ item: await delegate.update({ where: { id }, data: req.body }) });
    }),
  );

  return router;
}

export const categoriesRouter = lookupRouter(prisma.category as unknown as Delegate, 'Category', { vendors: true, products: true });
export const marketplacesRouter = lookupRouter(prisma.marketplace as unknown as Delegate, 'Marketplace', { vendors: true, products: true });
export const poChannelsRouter = lookupRouter(prisma.poChannel as unknown as Delegate, 'PO channel');

export const itemOptionsRouter = Router();
for (const key of ['size', 'colour', 'fabric', 'brand'] as const) {
  itemOptionsRouter.use(`/${key}s`, lookupRouter(prisma[key] as unknown as Delegate, key, { products: true }));
}
