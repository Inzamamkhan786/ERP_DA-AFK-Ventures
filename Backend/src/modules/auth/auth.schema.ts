import { z } from 'zod';

/** Indian mobile number: accepts +91 / 91 / 0 prefixes and separators, stores 10 digits. */
export const phone = z
  .string()
  .transform((v) => v.replace(/[\s-]/g, '').replace(/^(\+?91|0)(?=\d{10}$)/, ''))
  .pipe(z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit mobile number'));

const password = z.string().min(8, 'Password must be at least 8 characters').max(72);

export const registerSchema = z.object({
  name: z.string().trim().min(1),
  phone,
  email: z.email().toLowerCase().optional(),
  password,
  role: z.enum(['ADMIN', 'SALES', 'PURCHASE', 'WAREHOUSE', 'ACCOUNTS']).optional(),
});

export const loginSchema = z.object({
  phone,
  password: z.string().min(1),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: password,
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
