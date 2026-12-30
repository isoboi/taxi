import { z } from 'zod';

export const phoneSchema = z.string().regex(/^\+992\d{9}$/);
export const languageSchema = z.enum(['ru', 'tg']);
export const appSchema = z.enum(['passenger', 'driver']);
export const personNameSchema = z.string().trim().min(1).max(50);

export const requestCodeSchema = z.object({
  phone: phoneSchema,
  channel: z.enum(['telegram', 'sms']),
  /** Язык текста SMS. */
  language: languageSchema.default('ru'),
});
export type RequestCode = z.infer<typeof requestCodeSchema>;

export const requestCodeResultSchema = z.object({
  expiresAt: z.iso.datetime({ offset: true }),
  /** Через сколько секунд можно попросить код ещё раз. */
  resendAfterSec: z.int(),
});
export type RequestCodeResult = z.infer<typeof requestCodeResultSchema>;

export const verifyCodeSchema = z.object({
  phone: phoneSchema,
  code: z.string().regex(/^\d{4}$/),
  /** Нужно только новому человеку. У остальных имя берём из профиля (REG-1). */
  name: personNameSchema.optional(),
  language: languageSchema,
  app: appSchema,
});
export type VerifyCode = z.infer<typeof verifyCodeSchema>;

export const refreshSchema = z.object({ refresh: z.string().min(1).max(200) });

export const profileSchema = z.object({
  id: z.uuid(),
  phone: phoneSchema,
  name: z.string(),
  language: languageSchema,
});
export type Profile = z.infer<typeof profileSchema>;

export const tokensSchema = z.object({ access: z.string(), refresh: z.string() });
export type Tokens = z.infer<typeof tokensSchema>;

export const verifyCodeResultSchema = tokensSchema.extend({
  user: profileSchema,
  isNew: z.boolean(),
});
export type VerifyCodeResult = z.infer<typeof verifyCodeResultSchema>;

export const updateProfileSchema = z
  .object({ name: personNameSchema.optional(), language: languageSchema.optional() })
  .refine(({ name, language }) => name !== undefined || language !== undefined);
export type UpdateProfile = z.infer<typeof updateProfileSchema>;

/** PUT /me/device. Разрешения на уведомления нет: адреса тоже нет. */
export const deviceSchema = z
  .object({
    pushToken: z
      .string()
      .max(200)
      .regex(/^Expo(nent)?PushToken\[[^\]\s]+\]$/)
      .nullable(),
    platform: z.enum(['android', 'ios']),
    pushEnabled: z.boolean(),
  })
  .refine(({ pushToken, pushEnabled }) => pushToken !== null || !pushEnabled, {
    path: ['pushToken'],
  });
export type DeviceInput = z.infer<typeof deviceSchema>;
