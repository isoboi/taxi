import { z } from 'zod';
import { routeEndSchema } from './catalog.js';

/** POST /questions/{id}/answer. Какие ответы подходят, знает сам вопрос. */
export const answerSchema = z.object({ answer: z.string().min(1).max(40) });
export type Answer = z.infer<typeof answerSchema>;

/** Повторный ответ возвращает то же самое: главный первый. */
export const answeredSchema = z.object({ id: z.uuid(), answer: z.string() });
export type Answered = z.infer<typeof answeredSchema>;

/** CONF-7. keep: не дозвонились, но место оставляем. */
export const staffAnswerSchema = z.object({ answer: z.enum(['yes', 'no', 'keep']) });
export type StaffAnswer = z.infer<typeof staffAnswerSchema>;

/** GET /admin/attention. Ближайший выезд сверху. */
export const attentionSchema = z.object({
  items: z.array(
    z.object({
      type: z.literal('passenger_silent'),
      questionId: z.uuid(),
      requestId: z.uuid(),
      tripId: z.uuid(),
      departsAt: z.iso.datetime(),
      from: routeEndSchema,
      to: routeEndSchema,
      seats: z.array(z.number().int()),
      riderName: z.string(),
      riderPhone: z.string(),
      /** Записал другой человек: в приложении молчал он. */
      bookedBy: z.object({ name: z.string(), phone: z.string().nullable() }).nullable(),
      hasDriver: z.boolean(),
    }),
  ),
});
export type Attention = z.infer<typeof attentionSchema>;
