import bcrypt from 'bcryptjs';
import { timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../../env.js';
import { prisma } from '../../shared/db.js';
import { badRequest, conflict, notFound, unauthorized, ACCOUNT_DISABLED } from '../../shared/errors.js';
import type { User } from '../../generated/prisma/client.js';
import type { ChangePasswordInput, LoginInput, RegisterInput } from './auth.schema.js';

export const toPublicUser = ({ passwordHash: _hash, password: _plain, ...user }: User) => user;

const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Vendor logins keep a plain password; every other account is checked against its bcrypt hash. */
const passwordMatches = async (user: User, candidate: string) =>
  user.password !== null ? sameText(user.password, candidate) : user.passwordHash !== null && bcrypt.compare(candidate, user.passwordHash);

const signToken = (user: User) =>
  jwt.sign({ role: user.role }, env.jwtSecret, {
    subject: user.id,
    expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });

export const hasUsers = async () => (await prisma.user.count()) > 0;

export async function register(input: RegisterInput, { firstUser }: { firstUser: boolean }) {
  const existing = await prisma.user.findUnique({ where: { phone: input.phone } });
  if (existing) throw conflict('A user with this phone number already exists');
  if (input.email && (await prisma.user.findUnique({ where: { email: input.email } }))) {
    throw conflict('A user with this email already exists');
  }
  const role = firstUser ? 'ADMIN' : (input.role ?? 'SALES');
  const user = await prisma.user.create({
    data: {
      name: input.name,
      phone: input.phone,
      email: input.email ?? null,
      passwordHash: await bcrypt.hash(input.password, 12),
      // the very first account is always the admin
      role,
    },
  });
  return toPublicUser(user);
}

export async function login({ phone, password }: LoginInput) {
  const user = await prisma.user.findUnique({ where: { phone } });
  const ok = user && (await passwordMatches(user, password));
  if (!user || !ok) throw unauthorized('Invalid phone number or password');
  if (!user.isActive) throw unauthorized(ACCOUNT_DISABLED);
  return { token: signToken(user), user: toPublicUser(user) };
}

export async function me(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) throw notFound('User not found');
  return toPublicUser(user);
}

export async function changePassword(userId: string, input: ChangePasswordInput) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User not found');
  if (!(await passwordMatches(user, input.currentPassword))) {
    throw badRequest('Current password is incorrect');
  }
  await prisma.user.update({
    where: { id: userId },
    data: user.password !== null ? { password: input.newPassword } : { passwordHash: await bcrypt.hash(input.newPassword, 12) },
  });
}
