import { z } from 'zod';
import { routeEndSchema } from './catalog.js';
import { pointSchema } from './tracking.js';
import { seatNoSchema, tripCardSchema } from './trips.js';

const instant = z.iso.datetime({ offset: true });

/** POST /questions/{id}/answer. Какие ответы подходят, знает сам вопрос. */
export const answerSchema = z.object({ answer: z.string().min(1).max(40) });
export type Answer = z.infer<typeof answerSchema>;

/** POST /questions/{id}/answer-by-key. Ключ приходит в уведомлении с вопросом. */
export const answerByKeySchema = answerSchema.extend({ key: z.string().min(1).max(100) });
export type AnswerByKey = z.infer<typeof answerByKeySchema>;

/** Повторный ответ возвращает то же самое: главный первый. */
export const answeredSchema = z.object({ id: z.uuid(), answer: z.string() });
export type Answered = z.infer<typeof answeredSchema>;

/** CONF-7. keep: не дозвонились, но место оставляем. excused: неявку не засчитываем (BOARD-4). */
export const staffAnswerSchema = z.object({ answer: z.enum(['yes', 'no', 'keep', 'excused']) });
export type StaffAnswer = z.infer<typeof staffAnswerSchema>;

/** ATT-2. null: случай пока ничей. */
const assigneeSchema = z.object({ id: z.uuid(), name: z.string() }).nullable();
export const needsHelp = z.object({
  /** Вместе с type это номер случая: по нему его берут. */
  id: z.uuid(),
  assignee: assigneeSchema,
  tripId: z.uuid(),
  from: routeEndSchema,
  to: routeEndSchema,
});
export const driverContactSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  phone: z.string().nullable(),
});
/** Пассажир и водитель говорят разное (BOARD-4). */
const inCar = needsHelp.extend({
  questionId: z.uuid(),
  requestId: z.uuid(),
  departsAt: instant,
  riderName: z.string(),
  riderPhone: z.string(),
  driver: driverContactSchema,
});
/** SAFE-1. SOS принимаем и без поездки, поэтому здесь почти всё может быть null. */
export const sosCaseSchema = needsHelp.extend({
  type: z.literal('sos'),
  tripId: z.uuid().nullable(),
  from: routeEndSchema.nullable(),
  to: routeEndSchema.nullable(),
  departsAt: instant.nullable(),
  createdAt: instant,
  /** Где человек нажал кнопку. null: телефон места не знал. */
  position: pointSchema.nullable(),
  person: z.object({ name: z.string(), phone: z.string().nullable(), isDriver: z.boolean() }),
  driver: driverContactSchema.nullable(),
  plate: z.string().nullable(),
});
/** GET /admin/attention. Самое срочное сверху. */
export const attentionSchema = z.object({
  items: z.array(
    z.discriminatedUnion('type', [
      sosCaseSchema,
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
      /** DOC-1: в день поездки документ водителя уже не действует. */
      needsHelp.extend({
        type: z.literal('driver_document'),
        departsAt: instant,
        driver: driverContactSchema,
        /** Сколько пассажиров останется без машины. */
        people: z.int(),
      }),
      /** BOARD-4: на стоянке, но машину не видит. Неявку решает диспетчер. */
      inCar.extend({ type: z.literal('passenger_waiting') }),
      /** BOARD-4: «Да, я в машине», а водитель отметил «Не пришёл». */
      inCar.extend({ type: z.literal('in_car_dispute') }),
      /** BOARD-11: давно должны были приехать, а поездка не завершена. */
      needsHelp.extend({
        type: z.literal('trip_not_completed'),
        departsAt: instant,
        driver: driverContactSchema,
        people: z.int(),
      }),
    ]),
  ),
});
export type Attention = z.infer<typeof attentionSchema>;
export const attentionTypeSchema = z.enum([
  'sos',
  'passenger_silent',
  'no_driver',
  'driver_document',
  'passenger_waiting',
  'in_car_dispute',
  'trip_not_completed',
]);
export type AttentionType = z.infer<typeof attentionTypeSchema>;
/** POST /admin/attention/{type}/{id}/take. Если успел другой, здесь он. */
export const attentionTakenSchema = z.object({ assignee: assigneeSchema });
export type AttentionTaken = z.infer<typeof attentionTakenSchema>;

/** GET /admin/summary: сегодня и завтра. */
export const summarySchema = z.object({
  days: z.array(
    z.object({
      date: z.iso.date(),
      /** С водителем, вместе с завершёнными. */
      trips: z.int(),
      /** ATT-3: человек пока один. */
      alone: z.int(),
      /** ATT-3: двое и больше, водителя нет. */
      groups: z.int(),
      freeDrivers: z.int(),
    }),
  ),
});
export type Summary = z.infer<typeof summarySchema>;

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
/** Уведомления, на которые можно ответить кнопкой. Имя это и категория на телефоне. */
export const buttonNoticeSchema = z.enum(['ride_confirm', 'time_offer', 'driver_confirm']);
export type ButtonNotice = z.infer<typeof buttonNoticeSchema>;

/** Данные уведомления, все строками. Телефонов и имён здесь нет. */
export const pushDataSchema = z.object({
  type: z.string(),
  tripId: z.uuid().optional(),
  requestId: z.uuid().optional(),
  questionId: z.uuid().optional(),
});
export type PushData = z.infer<typeof pushDataSchema>;

/** То же с кнопками. Приложение закрыто и ничего не знает, поэтому всё нужное внутри. */
export const buttonPushDataSchema = pushDataSchema.extend({
  type: buttonNoticeSchema,
  questionId: z.uuid(),
  key: z.string(),
  language: z.enum(['ru', 'tg']),
  /** «09:50»: к какому времени прийти. */
  arrive: z.string(),
});
export type ButtonPushData = z.infer<typeof buttonPushDataSchema>;

/** GET /questions: на что нужно ответить сейчас. */
export const questionListSchema = z.object({ items: z.array(questionViewSchema) });
export type QuestionList = z.infer<typeof questionListSchema>;
