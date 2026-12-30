import { z } from 'zod';
import { personNameSchema, phoneSchema } from './auth.js';
import { routeEndSchema } from './catalog.js';
import { shiftSchema } from './matching.js';
import { CAR_SEATS } from './pricing.js';
import { timeOfDaySchema } from './time.js';

/** SEAT-1: 1 спереди, 2 сзади слева, 3 в центре, 4 справа. */
export const seatNoSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export type SeatNo = z.infer<typeof seatNoSchema>;
export const seatStatusSchema = z.enum(['free', 'held', 'taken', 'mine']);

const driverCardSchema = z.object({
  name: z.string(),
  /** REV-2: оценок мало, показываем «новый». */
  rating: z.number().nullable(),
  model: z.string(),
  color: z.string(),
});

export type DriverCard = z.infer<typeof driverCardSchema>;

/** Машина с водителем в списке. Номера машины и телефона здесь нет: они только у занявших место. */
export const driverCarSchema = z.object({
  id: z.uuid(),
  departsAt: z.iso.datetime({ offset: true }),
  seats: z.array(z.object({ seatNo: seatNoSchema, status: seatStatusSchema, price: z.int() })),
  driver: driverCardSchema,
});
export type DriverCar = z.infer<typeof driverCarSchema>;

export const nowQuerySchema = z.object({
  routeId: z.uuid(),
  seats: z.coerce.number().int().min(1).max(CAR_SEATS),
});

export type NowQuery = z.infer<typeof nowQuerySchema>;

/** GET /trips/now. now: часы сервера, на телефоне они могут врать. */
export const nowResultSchema = z.object({
  now: z.iso.datetime({ offset: true }),
  items: z.array(driverCarSchema),
});
export type NowResult = z.infer<typeof nowResultSchema>;

const instant = z.iso.datetime({ offset: true });
const tripWindowSchema = z.object({ start: instant, end: instant });
/** Статусы из базы: docs/04-database.md, раздел 5. */
export const tripStatusSchema = z.enum([
  'gathering',
  'full',
  'assigned',
  'confirmed',
  'boarding',
  'in_progress',
  'completed',
  'cancelled',
]);
export const requestStatusSchema = z.enum([
  'searching',
  'grouped',
  'driver_found',
  'confirmed',
  'onboard',
  'completed',
  'cancelled_by_passenger',
  'cancelled_by_service',
  'no_show',
]);

/** SEAT-12: о попутчике видно только место и желаемое время. */
export const seatViewSchema = z.object({
  seatNo: seatNoSchema,
  status: seatStatusSchema,
  price: z.int(),
  wantedTime: timeOfDaySchema.optional(),
});
export type SeatView = z.infer<typeof seatViewSchema>;

/** GET /trips/{id} */
export const tripViewSchema = z.object({
  id: z.uuid(),
  status: tripStatusSchema,
  from: routeEndSchema,
  to: routeEndSchema,
  window: tripWindowSchema,
  departsAt: instant.nullable(),
  /** BOARD-1: к какому времени прийти. */
  arriveBy: instant.nullable(),
  seats: z.array(seatViewSchema),
  /** До какого времени держим мой выбор. null: ничего не держим. */
  holdExpiresAt: instant.nullable(),
  driver: driverCardSchema.nullable(),
  version: z.int(),
  /** Часы сервера: на телефоне они могут врать. */
  now: instant,
});
export type TripView = z.infer<typeof tripViewSchema>;

export const seatsSchema = z
  .array(seatNoSchema)
  .min(1)
  .refine((seats) => new Set(seats).size === seats.length);

/** POST /trips/{id}/hold */
export const holdSeatsSchema = z.object({ seats: seatsSchema });
export type HoldSeats = z.infer<typeof holdSeatsSchema>;
export const holdResultSchema = z.object({
  now: instant,
  expiresAt: instant,
  seats: z.array(seatViewSchema),
});
export type HoldResult = z.infer<typeof holdResultSchema>;

/** POST /trips/{id}/take */
export const takeSeatsSchema = z.object({
  seats: seatsSchema,
  /** Что человек искал. Нет: он выбрал машину сам, например в «Сейчас». */
  search: z.object({ time: timeOfDaySchema, shift: shiftSchema }).optional(),
  /** Время машины, которое было на экране: точное (начало равно концу) или промежуток. */
  seenTime: tripWindowSchema,
  /** SEAT-11: заказ другому. */
  rider: z.object({ name: personNameSchema, phone: phoneSchema }).optional(),
  /** «Другая машина» (NODRV-2): эта заявка без водителя закроется, место сменится сразу. */
  replaces: z.uuid().toLowerCase().optional(),
});
export type TakeSeats = z.infer<typeof takeSeatsSchema>;
export const takeResultSchema = z.object({
  requestId: z.uuid(),
  status: requestStatusSchema,
  /** Сумма за все места в дирамах. */
  price: z.int(),
  trip: tripViewSchema,
});
export type TakeResult = z.infer<typeof takeResultSchema>;

/** GET /trips/search. outside: машины позже выбранного времени (TIME-16). */
export const searchQuerySchema = nowQuerySchema.extend({
  date: z.iso.date(),
  time: timeOfDaySchema,
  shift: shiftSchema,
  outside: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;

/** Карточка машины или группы на экране 3. */
export const tripCardSchema = z.object({
  id: z.uuid(),
  /** Когда поедем вместе с этим пассажиром. У точного времени начало равно концу. */
  window: tripWindowSchema,
  departsAt: instant.nullable(),
  seats: z.array(seatViewSchema.omit({ wantedTime: true })),
  /** Сколько мест уже занято. */
  people: z.int(),
  /** null: группа, водителя ещё ищем. */
  driver: driverCardSchema.nullable(),
});
export type TripCard = z.infer<typeof tripCardSchema>;
export const searchResultSchema = z.object({ now: instant, items: z.array(tripCardSchema) });
export type SearchResult = z.infer<typeof searchResultSchema>;

/** details у TRIP_FULL. */
export const tripFullDetailsSchema = z.object({
  seats: z.array(seatViewSchema),
  alternatives: z.array(tripCardSchema),
});
