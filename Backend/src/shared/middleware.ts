import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { ZodError, type ZodType } from 'zod';
import { env } from '../env.js';
import { prisma } from './db.js';
import { HttpError, forbidden, unauthorized, ACCOUNT_DISABLED } from './errors.js';
import type { Role } from '../generated/prisma/client.js';

export interface AuthUser {
  id: string;
  role: Role;
  vendorId: string | null;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

/** Wraps async handlers so thrown errors reach the error middleware (Express 5 does this too, kept explicit). */
export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export const validate =
  (schema: ZodType): RequestHandler =>
  (req, _res, next) => {
    req.body = schema.parse(req.body);
    next();
  };

export const requireAuth: RequestHandler = (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) throw unauthorized('Missing token');
  let userId: string;
  try {
    const payload = jwt.verify(header.slice(7), env.jwtSecret) as { sub: string; role: Role };
    userId = payload.sub;
  } catch {
    throw unauthorized('Invalid or expired token');
  }
  prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, vendorId: true, isActive: true } })
    .then((user) => {
      if (!user?.isActive) return next(unauthorized(ACCOUNT_DISABLED));
      req.user = { id: user.id, role: user.role, vendorId: user.vendorId };
      next();
    })
    .catch(next);
};

export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user) throw unauthorized();
    if (!roles.includes(req.user.role)) throw forbidden('You do not have access to this action');
    next();
  };

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'Route not found' });
};

export const errorHandler = (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Validation failed',
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
};
