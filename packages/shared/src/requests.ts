import { z } from 'zod';
import { personNameSchema, phoneSchema } from './auth.js';
import { frontFallbackSchema, seatWishSchema, shiftSchema } from './matching.js';
import { CAR_SEATS } from './pricing.js';
import { timeOfDaySchema } from './time.js';
import {
  requestStatusSchema,
  seatNoSchema,
  takeSeatsSchema,
  tripCardSchema,
  tripViewSchema,
} from './trips.js';

const instant = z.iso.datetime({ offset: true });

const base = z.object({
  routeId: z.uuid().toLowerCase(),
  seatsCount: z.int().min(1).max(CAR_SEATS),
  seatWish: seatWishSchema,
  frontFallback: frontFallbackSchema.default('back'),
  /** SEAT-11: заказ другому. */
  rider: z.object({ name: personNameSchema, phone: phoneSchema }).optional(),
});

/** Четыре места это вся машина, и наоборот. */
const isWholeCar = ({ seatsCount, seatWish }: { seatsCount: number; seatWish: string }) =>
  (seatsCount === CAR_SEATS) === (seatWish === 'whole_car');

/** POST /requests. У срочной заявки времени нет: ближайшее (TIME-8). */
export const createRequestSchema = z
  .discriminatedUnion('isUrgent', [
    base.extend({
      isUrgent: z.literal(false),
      date: z.iso.date(),
      time: timeOfDaySchema,
      shift: shiftSchema,
    }),
    base.extend({ isUrgent: z.literal(true) }),
  ])
  .refine(isWholeCar, { path: ['seatWish'] });
export type CreateRequest = z.infer<typeof createRequestSchema>;

/** PATCH /requests/{id}/time. День тот же: другой день это новая заявка (TIME-10). */
export const changeTimeSchema = z.object({ time: timeOfDaySchema, shift: shiftSchema });
export type ChangeTime = z.infer<typeof changeTimeSchema>;

export const requestViewSchema = z.object({
  id: z.uuid(),
  status: requestStatusSchema,
  isUrgent: z.boolean(),
  wantedAt: instant,
  shift: shiftSchema,
  /** Промежуток этого пассажира. Общий промежуток группы лежит в trip.window. */
  window: z.object({ start: instant, end: instant }),
  seatsCount: z.int(),
  seatWish: seatWishSchema,
  frontFallback: frontFallbackSchema,
  /** Места именно этой заявки. В trip.seats «mine» это все места человека. */
  seats: z.array(seatNoSchema),
  /** Сумма в дирамах. null: мест у заявки больше нет. */
  price: z.int().nullable(),
  /** SEAT-11: кого записали. null: едет сам. */
  rider: z.object({ name: z.string(), phone: z.string() }).nullable(),
  /** DRV-2: группа собрана и водители её видят. */
  isShownToDrivers: z.boolean(),
  /** «Выехать втроём» (SHORT-5). null: сейчас так нельзя. */
  short: z
    .object({
      /** Моя сумма, если поедем втроём. */
      price: z.int(),
      hasAgreed: z.boolean(),
      /** Сколько из трёх мест уже согласны. */
      agreedSeats: z.int(),
    })
    .nullable(),
  trip: tripViewSchema.nullable(),
  /** Как найти машину и позвонить водителю. null: водителя нет или заявка отменена. */
  car: z
    .object({
      plate: z.string(),
      /** SAFE-3. null: поездка давно закончилась. */
      phone: z.string().nullable(),
    })
    .nullable(),
  /** REV-1: водителя ещё можно оценить. */
  canReview: z.boolean(),
});
export type RequestView = z.infer<typeof requestViewSchema>;

/** POST /requests/{id}/agree-short. false: передумал, пока водителя нет. */
export const agreeShortSchema = z.object({ agree: z.boolean() });
export type AgreeShort = z.infer<typeof agreeShortSchema>;

/** GET /requests */
export const requestsQuerySchema = z.object({
  scope: z.enum(['active', 'past']),
  cursor: z.uuid().toLowerCase().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type RequestsQuery = z.infer<typeof requestsQuerySchema>;
export const requestListSchema = z.object({
  items: z.array(requestViewSchema),
  nextCursor: z.uuid().nullable(),
});
export type RequestList = z.infer<typeof requestListSchema>;

// Админка: заявка по звонку, CALL-1…CALL-4

/** POST, а не GET: телефон не должен попасть в адрес и журналы. */
export const staffSearchSchema = z.object({
  routeId: z.uuid().toLowerCase(),
  date: z.iso.date(),
  time: timeOfDaySchema,
  shift: shiftSchema,
  seats: z.int().min(1).max(CAR_SEATS),
  /** Уже спросили телефон: скажем, есть ли аккаунт и ограничение. */
  phone: phoneSchema.optional(),
});
export type StaffSearch = z.infer<typeof staffSearchSchema>;

/** Карточка для сотрудника: в отличие от приложения, с именами. */
export const staffCarSchema = tripCardSchema.extend({
  riders: z.array(z.object({ name: z.string(), seats: z.array(seatNoSchema) })),
});
export type StaffCar = z.infer<typeof staffCarSchema>;
export const staffSearchResultSchema = z.object({
  now: instant,
  items: z.array(staffCarSchema),
  /** TIME-16: позже выбранного времени. */
  later: z.array(staffCarSchema),
  /** null: телефон не прислали или аккаунта нет. */
  passenger: z
    .object({
      name: z.string(),
      /** CANC-6. Записать всё равно можно. */
      restrictedUntil: instant.nullable(),
    })
    .nullable(),
});
export type StaffSearchResult = z.infer<typeof staffSearchResultSchema>;

const caller = z.object({ name: personNameSchema, phone: phoneSchema });
/** POST /admin/requests. trip: места уже держит этот сотрудник. new: как своя заявка (SEAT-8). */
export const staffRequestSchema = z.discriminatedUnion('car', [
  z.object({
    car: z.literal('trip'),
    tripId: z.uuid().toLowerCase(),
    ...takeSeatsSchema.pick({ seats: true, search: true, seenTime: true }).shape,
    rider: caller,
  }),
  base
    .extend({
      car: z.literal('new'),
      date: z.iso.date(),
      time: timeOfDaySchema,
      shift: shiftSchema,
      rider: caller,
    })
    .refine(isWholeCar, { path: ['seatWish'] }),
]);
export type StaffRequest = z.infer<typeof staffRequestSchema>;
export const staffRequestResultSchema = z.object({
  requestId: z.uuid(),
  tripId: z.uuid(),
  status: requestStatusSchema,
  seats: z.array(seatNoSchema),
  /** Сумма за все места в дирамах. */
  price: z.int(),
  window: z.object({ start: instant, end: instant }),
  departsAt: instant.nullable(),
  /** Сколько мест занято вместе с этим человеком. */
  people: z.int(),
});
export type StaffRequestResult = z.infer<typeof staffRequestResultSchema>;
