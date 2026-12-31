import { z } from 'zod';
import { staffReasonBodySchema } from './cancellations.js';
import { routeEndSchema } from './catalog.js';
import { driverContactSchema, questionTypeSchema } from './questions.js';
import { requestStatusSchema, seatNoSchema, tripStatusSchema } from './trips.js';

const instant = z.iso.datetime({ offset: true });

/** POST /admin/trips/search. Не GET: в адресе остался бы телефон. */
export const adminTripsQuerySchema = z.object({
  /** Телефон пассажира или водителя, номер машины. */
  search: z.string().trim().max(50).optional(),
  date: z.iso.date().optional(),
  routeId: z.uuid().toLowerCase().optional(),
  status: tripStatusSchema.optional(),
  cursor: z.uuid().toLowerCase().optional(),
  limit: z.int().min(1).max(100).default(50),
});
export type AdminTripsQuery = z.infer<typeof adminTripsQuerySchema>;

export const adminTripCardSchema = z.object({
  id: z.uuid(),
  status: tripStatusSchema,
  from: routeEndSchema,
  to: routeEndSchema,
  date: z.iso.date(),
  /** null: точного времени ещё нет, есть только промежуток. */
  departsAt: instant.nullable(),
  window: z.object({ start: instant, end: instant }),
  /** Сколько мест занято. */
  people: z.int(),
  driver: driverContactSchema.nullable(),
  plate: z.string().nullable(),
});
export type AdminTripCard = z.infer<typeof adminTripCardSchema>;
export const adminTripsPageSchema = z.object({
  items: z.array(adminTripCardSchema),
  nextCursor: z.uuid().nullable(),
});
export type AdminTripsPage = z.infer<typeof adminTripsPageSchema>;

const riderSchema = z.object({
  requestId: z.uuid(),
  status: requestStatusSchema,
  name: z.string(),
  phone: z.string(),
  /** Записал другой человек. null: заказал сам или аккаунта нет. */
  bookedBy: z.object({ name: z.string(), phone: z.string().nullable() }).nullable(),
  /** false: записан по звонку, вопросы в приложении ему не приходят. */
  hasAccount: z.boolean(),
  /** Отменённая заявка мест уже не держит. */
  seats: z.array(seatNoSchema),
  /** Вместе с доплатой за пустое место. */
  price: z.int(),
  window: z.object({ start: instant, end: instant }),
  confirmedAt: instant.nullable(),
  cancelledAt: instant.nullable(),
  noShows: z.array(
    z.object({
      id: z.uuid(),
      isLateCancel: z.boolean(),
      removedAt: instant.nullable(),
      removeReason: z.string().nullable(),
    }),
  ),
  canRelease: z.boolean(),
});

/** Кто это сделал. name: null у system, и если человека уже нет. */
const actorSchema = z.object({
  kind: z.enum(['system', 'passenger', 'driver', 'staff']),
  name: z.string().nullable(),
});

export const adminTripSchema = adminTripCardSchema.extend({
  /** Когда поедет, если водителя назначить сейчас. null: назначить уже нельзя. */
  plannedAt: instant.nullable(),
  isDriverCar: z.boolean(),
  /** Места своих людей водителя. */
  ownSeats: z.array(seatNoSchema),
  surcharge: z.int(),
  canAssign: z.boolean(),
  canCancel: z.boolean(),
  /** Все, кто был в этой поездке, и отменившие тоже. */
  riders: z.array(riderSchema),
  /** Старые сверху. */
  events: z.array(
    z.object({
      id: z.uuid(),
      type: z.string(),
      at: instant,
      actor: actorSchema,
      requestId: z.uuid().nullable(),
      /** О каком водителе запись: назначили его или сняли. */
      driverName: z.string().nullable(),
      /** Причина словом (illness, cancelled) или текстом сотрудника. */
      reason: z.string().nullable(),
    }),
  ),
  questions: z.array(
    z.object({
      id: z.uuid(),
      type: questionTypeSchema,
      status: z.enum(['open', 'answered', 'expired', 'closed']),
      /** null: вопрос водителю. */
      requestId: z.uuid().nullable(),
      answer: z.string().nullable(),
      askedAt: instant,
      answeredAt: instant.nullable(),
      /** Ответ записал сотрудник. */
      answeredBy: z.string().nullable(),
    }),
  ),
  notifications: z.array(
    z.object({
      id: z.uuid(),
      type: z.string(),
      channel: z.enum(['push', 'sms', 'telegram']),
      /** delivered: дошло. skipped: стало не нужно. */
      status: z.enum(['pending', 'sent', 'delivered', 'failed', 'skipped']),
      /** Имя, а если аккаунта нет, то телефон. */
      to: z.string().nullable(),
      createdAt: instant,
      sentAt: instant.nullable(),
    }),
  ),
});
export type AdminTrip = z.infer<typeof adminTripSchema>;

/** POST /admin/trips/{id}/assign-driver */
export const assignDriverSchema = staffReasonBodySchema.partial().extend({
  driverId: z.uuid().toLowerCase(),
  /**
   * Кто за рулём на экране у сотрудника, null: никого. Водитель успел смениться: молча
   * второго не снимаем.
   */
  currentDriverId: z.uuid().toLowerCase().nullable(),
});
export type AssignDriver = z.infer<typeof assignDriverSchema>;
