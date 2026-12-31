import { z } from 'zod';
import { languageSchema, phoneSchema } from './auth.js';

/** REG-5: details.reason у ACCOUNT_IN_USE. trip: активная заявка или поездка. */
export const keepReasonSchema = z.enum(['trip', 'sos', 'debt', 'balance']);
export type KeepReason = z.infer<typeof keepReasonSchema>;

/** POST /admin/users/search. Не GET: в адресе остался бы телефон. */
export const findUserSchema = z.object({ phone: phoneSchema });
export type FindUser = z.infer<typeof findUserSchema>;

export const foundUserSchema = z.object({
  user: z
    .object({
      id: z.uuid(),
      name: z.string(),
      phone: z.string(),
      language: languageSchema,
      isDriver: z.boolean(),
      createdAt: z.iso.datetime({ offset: true }),
      /** Почему удалить пока нельзя. null: можно. */
      keepReason: keepReasonSchema.nullable(),
    })
    .nullable(),
});
export type FoundUser = z.infer<typeof foundUserSchema>;
