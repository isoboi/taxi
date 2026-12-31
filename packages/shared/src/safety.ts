import { z } from 'zod';
import { sosCaseSchema } from './questions.js';

/**
 * POST /sos. Непонятное место или поездку отбрасываем, а не отвечаем ошибкой:
 * просьба о помощи важнее (SAFE-7).
 */
export const sosSchema = z.object({
  tripId: z.uuid().toLowerCase().nullable().catch(null),
  lat: z.number().min(-90).max(90).nullable().catch(null),
  lng: z.number().min(-180).max(180).nullable().catch(null),
});
export type Sos = z.infer<typeof sosSchema>;
export const sosSentSchema = z.object({ id: z.uuid() });
export type SosSent = z.infer<typeof sosSentSchema>;

export const caseStatusSchema = z.enum(['open', 'in_work', 'resolved']);
export type CaseStatus = z.infer<typeof caseStatusSchema>;

/** GET /admin/sos. Новые сверху. */
export const caseQuerySchema = z.object({
  status: caseStatusSchema.optional(),
  cursor: z.uuid().toLowerCase().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type CaseQuery = z.infer<typeof caseQuerySchema>;

export const sosEntrySchema = sosCaseSchema.extend({
  status: caseStatusSchema,
  resolution: z.string().nullable(),
});
export type SosEntry = z.infer<typeof sosEntrySchema>;
export const sosPageSchema = z.object({
  items: z.array(sosEntrySchema),
  nextCursor: z.uuid().nullable(),
});
export type SosPage = z.infer<typeof sosPageSchema>;

/** PATCH /admin/sos/{id}: случай решён, и чем закончилось. */
export const resolutionSchema = z.object({ resolution: z.string().trim().min(1).max(1000) });
export type Resolution = z.infer<typeof resolutionSchema>;
