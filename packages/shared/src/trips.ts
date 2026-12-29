import { z } from 'zod';
import { CAR_SEATS } from './pricing.js';

/** SEAT-1: 1 спереди, 2 сзади слева, 3 в центре, 4 справа. */
export const seatNoSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export type SeatNo = z.infer<typeof seatNoSchema>;
export const seatStatusSchema = z.enum(['free', 'held', 'taken', 'mine']);

/** Машина с водителем в списке. Номера машины и телефона здесь нет: они только у занявших место. */
export const driverCarSchema = z.object({
  id: z.uuid(),
  departsAt: z.iso.datetime({ offset: true }),
  seats: z.array(z.object({ seatNo: seatNoSchema, status: seatStatusSchema, price: z.int() })),
  driver: z.object({
    name: z.string(),
    /** REV-2: оценок мало, показываем «новый». */
    rating: z.number().nullable(),
    model: z.string(),
    color: z.string(),
  }),
});
export type DriverCar = z.infer<typeof driverCarSchema>;

export const nowQuerySchema = z.object({
  routeId: z.uuid(),
  seats: z.coerce.number().int().min(1).max(CAR_SEATS),
});

/** GET /trips/now. now: часы сервера, на телефоне они могут врать. */
export const nowResultSchema = z.object({
  now: z.iso.datetime({ offset: true }),
  items: z.array(driverCarSchema),
});
export type NowResult = z.infer<typeof nowResultSchema>;
