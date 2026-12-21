import type { Request, Response } from 'express';
import { unauthorized } from '../../shared/errors.js';
import * as service from './auth.service.js';

const currentUserId = (req: Request) => {
  if (!req.user) throw unauthorized();
  return req.user.id;
};

export async function register(req: Request, res: Response) {
  // firstUser is set by the route guard
  const user = await service.register(req.body, { firstUser: res.locals.firstUser === true });
  res.status(201).json({ user });
}

export async function login(req: Request, res: Response) {
  res.json(await service.login(req.body));
}

export async function me(req: Request, res: Response) {
  res.json({ user: await service.me(currentUserId(req)) });
}

export async function changePassword(req: Request, res: Response) {
  await service.changePassword(currentUserId(req), req.body);
  res.json({ message: 'Password updated' });
}
