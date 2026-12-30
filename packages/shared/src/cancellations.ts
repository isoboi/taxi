import { z } from 'zod';
import { routeEndSchema } from './catalog.js';

const instant = z.iso.datetime({ offset: true });

/** GET /requests/{id}/cancel-preview */
export const cancelPreviewSchema = z.object({
  isFree: z.boolean(),
  /** Почему бесплатно. late: уже нет, отмена станет неявкой (CANC-4). */
  reason: z.enum(['no_driver', 'early', 'question', 'urgent', 'driver_found', 'late']),
  /** Сколько неявок уже есть. Эта в счёт ещё не вошла. */
  noShowCount: z.int(),
});
export type CancelPreview = z.infer<typeof cancelPreviewSchema>;

/**
 * POST /requests/{id}/cancel. Пока человек думал, отмена могла перестать быть бесплатной:
 * без acceptNoShow неявку не записываем, а отвечаем TRIP_CHANGED.
 */
export const cancelRequestSchema = z
  .object({ acceptNoShow: z.boolean().default(false) })
  .default({ acceptNoShow: false });
export type CancelRequest = z.infer<typeof cancelRequestSchema>;

/** CANC-9. Остальные причины ставит сервер. */
export const driverCancelReasonSchema = z.enum([
  'vehicle_problem',
  'illness',
  'plans_changed',
  'other',
]);
/** POST /driver/trips/{id}/cancel */
export const cancelTripSchema = z.object({
  reason: driverCancelReasonSchema,
  comment: z.string().trim().min(1).max(300).optional(),
});
export type CancelTrip = z.infer<typeof cancelTripSchema>;

/** Ответ на отмену и на cancel-preview. */
export const tripCancelSchema = z.object({
  /** Какая это отмена по счёту. null: пассажиров нет, отменой не считаем. */
  number: z.int().nullable(),
  /** До какого времени водитель заблокирован после этой отмены. */
  blockedUntil: instant.nullable(),
});
export type TripCancel = z.infer<typeof tripCancelSchema>;

const cancellationSchema = z.object({
  reason: z.enum([...driverCancelReasonSchema.options, 'no_answer', 'not_arrived']),
  comment: z.string().nullable(),
  createdAt: instant,
  from: routeEndSchema,
  to: routeEndSchema,
  departsAt: instant.nullable(),
});

/** GET /driver/cancellations: отмены, которые сейчас в счёте. Последние сверху. */
export const cancellationsSchema = z.object({ items: z.array(cancellationSchema) });
export type Cancellations = z.infer<typeof cancellationsSchema>;

/** GET /admin/blocks: кто заблокирован и у кого осталась одна отмена. */
export const blocksSchema = z.object({
  items: z.array(
    z.object({
      driverId: z.uuid(),
      name: z.string(),
      phone: z.string().nullable(),
      block: z.object({ id: z.uuid(), startsAt: instant, endsAt: instant }).nullable(),
      /** Отмен в счёте. */
      count: z.int(),
      /** За cancel_days. isCounted: false, если блокировку снимали уже после неё. */
      cancellations: z.array(cancellationSchema.extend({ isCounted: z.boolean() })),
    }),
  ),
});
export type Blocks = z.infer<typeof blocksSchema>;

/** POST /admin/blocks/{id}/lift, POST /admin/no-shows/{id}/remove */
export const staffReasonBodySchema = z.object({ reason: z.string().trim().min(1).max(300) });
export type StaffReasonBody = z.infer<typeof staffReasonBodySchema>;
