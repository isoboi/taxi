import { z } from 'zod';
import { routeEndSchema } from './catalog.js';
import { seatNoSchema, tripCardSchema } from './trips.js';

const instant = z.iso.datetime({ offset: true });

/** POST /questions/{id}/answer. Какие ответы подходят, знает сам вопрос. */
export const answerSchema = z.object({ answer: z.string().min(1).max(40) });
export type Answer = z.infer<typeof answerSchema>;

/** Повторный ответ возвращает то же самое: главный первый. */
export const answeredSchema = z.object({ id: z.uuid(), answer: z.string() });
export type Answered = z.infer<typeof answeredSchema>;

/** CONF-7. keep: не дозвонились, но место оставляем. */
export const staffAnswerSchema = z.object({ answer: z.enum(['yes', 'no', 'keep']) });
export type StaffAnswer = z.infer<typeof staffAnswerSchema>;

const needsHelp = z.object({
  tripId: z.uuid(),
  from: routeEndSchema,
  to: routeEndSchema,
});
/** GET /admin/attention. Самое срочное сверху. */
export const attentionSchema = z.object({
  items: z.array(
    z.discriminatedUnion('type', [
      /** CONF-4: не ответил на «Вы едете?». */
      needsHelp.extend({
        type: z.literal('passenger_silent'),
        questionId: z.uuid(),
        requestId: z.uuid(),
        departsAt: instant,
        seats: z.array(z.int()),
        riderName: z.string(),
        riderPhone: z.string(),
        /** Записал другой человек: в приложении молчал он. */
        bookedBy: z.object({ name: z.string(), phone: z.string().nullable() }).nullable(),
        hasDriver: z.boolean(),
      }),
      /** NODRV-1, NODRV-3: нужен водитель. */
      needsHelp.extend({
        type: z.literal('no_driver'),
        /** null: точного времени ещё нет, есть только крайний срок. */
        departsAt: instant.nullable(),
        until: instant,
        isUrgent: z.boolean(),
        riders: z.array(
          z.object({
            requestId: z.uuid(),
            name: z.string(),
            phone: z.string(),
            seats: z.array(z.int()),
          }),
        ),
      }),
    ]),
  ),
});
export type Attention = z.infer<typeof attentionSchema>;

export const questionTypeSchema = z.enum([
  'ride_confirm',
  'time_offer',
  'surcharge',
  'wait_longer',
  'in_car',
  'no_driver_choice',
  'short_trip',
]);

/** GET /questions/{id}. Один вид на все вопросы: чего у вопроса нет, то null или пусто. */
export const questionViewSchema = z.object({
  id: z.uuid(),
  type: questionTypeSchema,
  /** closed: поездка изменилась, отвечать уже не на что. */
  status: z.enum(['open', 'answered', 'expired', 'closed']),
  answer: z.string().nullable(),
  /** Какие ответы принимает сервер. */
  options: z.array(z.string()),
  expiresAt: instant,
  /** Часы сервера: на телефоне они могут врать. */
  now: instant,
  tripId: z.uuid().nullable(),
  /** null: вопрос водителю. */
  requestId: z.uuid().nullable(),
  from: routeEndSchema,
  to: routeEndSchema,
  /** Выезд, о котором спрашиваем. null: точного времени ещё нет. */
  departsAt: instant.nullable(),
  /** Обычная сумма: пассажиру за его места, водителю со всех пассажиров. */
  price: z.int(),
  /** Сумма с доплатой за пустое место (SHORT-2). null: о ней речи нет. */
  surchargePrice: z.int().nullable(),
  /** Что ответили другие: места без имён. null: ещё молчат. */
  others: z.array(z.object({ seats: z.array(seatNoSchema), hasAgreed: z.boolean().nullable() })),
  /** Другие машины дня (SEAT-17), только у no_driver_choice. */
  alternatives: z.array(tripCardSchema),
});
export type QuestionView = z.infer<typeof questionViewSchema>;
/** GET /questions: на что нужно ответить сейчас. */
export const questionListSchema = z.object({ items: z.array(questionViewSchema) });
export type QuestionList = z.infer<typeof questionListSchema>;
