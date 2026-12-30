import { z } from 'zod';

/** POST /questions/{id}/answer. Какие ответы подходят, знает сам вопрос. */
export const answerSchema = z.object({ answer: z.string().min(1).max(40) });
export type Answer = z.infer<typeof answerSchema>;

/** Повторный ответ возвращает то же самое: главный первый. */
export const answeredSchema = z.object({ id: z.uuid(), answer: z.string() });
export type Answered = z.infer<typeof answeredSchema>;
