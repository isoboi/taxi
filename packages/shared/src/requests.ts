import { z } from 'zod';
import { personNameSchema, phoneSchema } from './auth.js';
import { frontFallbackSchema, seatWishSchema, shiftSchema } from './matching.js';
import { CAR_SEATS } from './pricing.js';
import { timeOfDaySchema } from './time.js';
import { requestStatusSchema, seatNoSchema, tripViewSchema } from './trips.js';

const instant = z.iso.datetime({ offset: true });

const base = z.object({
  routeId: z.uuid().toLowerCase(),
  seatsCount: z.int().min(1).max(CAR_SEATS),
  seatWish: seatWishSchema,
  frontFallback: frontFallbackSchema.default('back'),
  /** SEAT-11: заказ другому. */
  rider: z.object({ name: personNameSchema, phone: phoneSchema }).optional(),
});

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
  .refine(({ seatsCount, seatWish }) => (seatsCount === CAR_SEATS) === (seatWish === 'whole_car'), {
    path: ['seatWish'],
  });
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
