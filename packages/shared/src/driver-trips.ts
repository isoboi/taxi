import { z } from 'zod';
import { routeEndSchema } from './catalog.js';
import { driverWaitSchema, seatWishSchema } from './matching.js';
import { timeOfDaySchema } from './time.js';
import { requestStatusSchema, seatNoSchema, tripStatusSchema } from './trips.js';

const instant = z.iso.datetime({ offset: true });
const seats = z.array(seatNoSchema);
const windowSchema = z.object({ start: instant, end: instant });

/** Всё в дирамах. commissionRate в сотых долях процента: 800 это 8%. */
const moneySchema = z.object({
  passengers: z.int(),
  commissionRate: z.int(),
  commission: z.int(),
  /** Сколько останется водителю. */
  driver: z.int(),
});

/** GET /driver/groups */
export const groupsQuerySchema = z.object({
  routeId: z.uuid().toLowerCase(),
  date: z.iso.date(),
});
export type GroupsQuery = z.infer<typeof groupsQuerySchema>;

export const groupCardSchema = z.object({
  id: z.uuid(),
  /** Когда поедем, если взять сейчас. У неполной группы время ещё может измениться (DRV-14). */
  departsAt: instant,
  /** Сколько мест занято. */
  people: z.int(),
  isFull: z.boolean(),
  isUrgent: z.boolean(),
  money: moneySchema,
  /** DRV-9: у водителя другая поездка. С какого времени он свободен. null: взять можно. */
  freeFrom: instant.nullable(),
});
export type GroupCard = z.infer<typeof groupCardSchema>;
export const groupsResultSchema = z.object({ now: instant, items: z.array(groupCardSchema) });
export type GroupsResult = z.infer<typeof groupsResultSchema>;

/** DRV-10: до взятия у пассажира нет ни имени, ни телефона, ни номера заявки. */
const groupRiderSchema = z.object({
  seats,
  price: z.int(),
  wantedTime: timeOfDaySchema,
  /** REV-2: null: оценок мало. */
  rating: z.number().nullable(),
});
const placesShape = {
  from: routeEndSchema,
  to: routeEndSchema,
  /** BOARD-1: к какому времени быть на месте. */
  arriveBy: instant,
  version: z.int(),
  now: instant,
};

/** GET /driver/groups/{tripId} */
export const groupViewSchema = groupCardSchema.extend({
  ...placesShape,
  riders: z.array(groupRiderSchema),
});
export type GroupView = z.infer<typeof groupViewSchema>;

/** POST /driver/groups/{tripId}/accept. Что было на экране: другое молча не берём (DRV-14). */
export const acceptGroupSchema = z.object({ version: z.int().min(0), departsAt: instant });
export type AcceptGroup = z.infer<typeof acceptGroupSchema>;

/** Вкладка «Заявки» и «Нашли ещё». Имени и телефона здесь нет (DRV-10). */
export const waitingRiderSchema = groupRiderSchema.extend({
  requestId: z.uuid(),
  /** Когда человеку подходит. */
  window: windowSchema,
  wish: seatWishSchema,
  /** «Моя машина», куда он сядет. null: взятие создаст новую. */
  tripId: z.uuid().nullable(),
  /** Когда поедем, если взять сейчас. */
  departsAt: instant,
  isUrgent: z.boolean(),
  /** Сколько он добавит. */
  money: moneySchema,
  /** DRV-9: у водителя другая поездка. С какого времени он свободен. null: взять можно. */
  freeFrom: instant.nullable(),
});
export type WaitingRider = z.infer<typeof waitingRiderSchema>;
/** GET /driver/requests и GET /driver/trips/{id}/offers */
export const waitingRidersSchema = z.object({ now: instant, items: z.array(waitingRiderSchema) });
export type WaitingRiders = z.infer<typeof waitingRidersSchema>;

/** POST /driver/requests/{id}/accept. Что было на экране: другое молча не берём (DRV-14). */
export const acceptRequestSchema = waitingRiderSchema.pick({
  tripId: true,
  departsAt: true,
  price: true,
});
export type AcceptRequest = z.infer<typeof acceptRequestSchema>;

/** POST /driver/trips: «Свои пассажиры» (DRV-7). Одно место точно остаётся для поиска. */
export const createCarSchema = groupsQuerySchema.extend({
  time: timeOfDaySchema,
  wait: driverWaitSchema,
  ownSeats: seats
    .min(1)
    .max(3)
    .refine((all) => new Set(all).size === all.length),
});
export type CreateCar = z.infer<typeof createCarSchema>;

/** PATCH /driver/trips/{id}/time (DRV-11) */
export const changeDepartureSchema = z.object({ departsAt: instant });
export type ChangeDeparture = z.infer<typeof changeDepartureSchema>;

/** Время на телефоне: без сети действие приходит позже (BOARD-7). */
const pressedShape = { at: instant };
/** POST /driver/trips/{id}/arrived и /start */
export const pressedSchema = z.object(pressedShape);
export type Pressed = z.infer<typeof pressedSchema>;
/** POST /driver/trips/{id}/board. seats: сколько человек пришло (BOARD-6). */
export const boardSchema = z.object({
  ...pressedShape,
  requestId: z.uuid().toLowerCase(),
  seats: z.int().min(1).max(4),
});
export type Board = z.infer<typeof boardSchema>;
/** POST /driver/trips/{id}/no-show */
export const noShowSchema = boardSchema.omit({ seats: true });
export type NoShowMark = z.infer<typeof noShowSchema>;
/** POST /driver/trips/{id}/extra-passenger (BOARD-5) */
export const extraPassengerSchema = noShowSchema.extend({ seatNo: seatNoSchema });
export type ExtraPassenger = z.infer<typeof extraPassengerSchema>;
/** POST /driver/trips/{id}/complete */
export const completeTripSchema = z.object({
  ...pressedShape,
  payments: z
    .array(z.object({ requestId: z.uuid().toLowerCase(), method: z.enum(['cash', 'qr']) }))
    .max(4)
    .refine((all) => new Set(all.map(({ requestId }) => requestId)).size === all.length),
});
export type CompleteTrip = z.infer<typeof completeTripSchema>;

/** Взятая поездка, GET /driver/trips/{id}. */
export const driverTripSchema = z.object({
  id: z.uuid(),
  status: tripStatusSchema,
  departsAt: instant,
  /** Пассажиры сервиса. */
  people: z.int(),
  /** DRV-7: места людей водителя, в money их нет (COM-4). */
  ownSeats: seats,
  money: moneySchema,
  ...placesShape,
  /** «Моя машина»: водитель собирает её сам. */
  isDriverCar: z.boolean(),
  /** DRV-11: в каких пределах можно менять выезд и каким шагом. null: менять нельзя. */
  timeRange: windowSchema.extend({ stepMin: z.int() }).nullable(),
  riders: z.array(
    groupRiderSchema.extend({
      requestId: z.uuid(),
      status: requestStatusSchema,
      window: windowSchema,
      name: z.string(),
      /** SAFE-3. null: поездка давно закончилась. */
      phone: z.string().nullable(),
      /** REV-1: пассажира ещё можно оценить. Записан по звонку без аккаунта: нельзя. */
      canReview: z.boolean(),
    }),
  ),
});
export type DriverTrip = z.infer<typeof driverTripSchema>;

/** GET /driver/trips */
export const driverTripsQuerySchema = z.object({
  scope: z.enum(['active', 'past']),
  cursor: z.uuid().toLowerCase().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type DriverTripsQuery = z.infer<typeof driverTripsQuerySchema>;
export const driverTripListSchema = z.object({
  items: z.array(
    driverTripSchema.pick({
      id: true,
      status: true,
      from: true,
      to: true,
      departsAt: true,
      people: true,
      ownSeats: true,
      money: true,
    }),
  ),
  nextCursor: z.uuid().nullable(),
});
export type DriverTripList = z.infer<typeof driverTripListSchema>;
