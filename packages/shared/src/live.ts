import { z } from 'zod';

/**
 * События WebSocket. Внутри только номера: подробности приложение запрашивает само обычным
 * запросом, и чужие данные через событие уйти не могут (SEAT-12).
 */
export const liveEvents = {
  'trip.changed': z.object({ tripId: z.uuid() }),
  'cars.changed': z.object({ routeId: z.uuid(), date: z.iso.date() }),
  'request.changed': z.object({ requestId: z.uuid() }),
};
export type LiveEventName = keyof typeof liveEvents;
export type LiveEventData<Name extends LiveEventName> = z.infer<(typeof liveEvents)[Name]>;

/** События для сотрудников. В приложения не уходят. */
export const staffEvents = {
  'sos.created': z.object({ id: z.uuid() }),
  /** Случай появился, его взяли, отпустили или решили. */
  'attention.changed': z.object({}),
};
export type StaffEventName = keyof typeof staffEvents;
export type StaffEventData<Name extends StaffEventName> = z.infer<(typeof staffEvents)[Name]>;

/** POST /admin/live: пропуск в WebSocket на минуту. Cookie админки туда не доходит. */
export const liveTicketSchema = z.object({ token: z.string() });
export type LiveTicket = z.infer<typeof liveTicketSchema>;

/** О чём просит сообщать экран. Свои заявки приходят сами, просить о них не нужно. */
export const watchSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('trip'), tripId: z.uuid().toLowerCase() }),
  z.object({
    kind: z.literal('cars'),
    routeId: z.uuid().toLowerCase(),
    date: z.iso.date(),
  }),
]);
export type Watch = z.infer<typeof watchSchema>;

/** Имя комнаты на сервере и ключ подписки в приложении. */
export const roomOf = (watch: Watch): string =>
  watch.kind === 'trip' ? `trip:${watch.tripId}` : `cars:${watch.routeId}:${watch.date}`;
