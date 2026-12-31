/** Правила отправки из docs/10, разделы 1–3 и 6. */
interface NoticeType {
  app: 'passenger' | 'driver';
  /** Канал Android: приложение создаёт их с такими же именами. */
  channelId: 'important' | 'trip' | 'groups';
  /** Ночью без звука: quiet_from, quiet_to. */
  isQuietAtNight: boolean;
  /** Push не дошёл: отправляем SMS. */
  hasSms: boolean;
}

export const NOTICES = {
  driver_found: {
    app: 'passenger',
    channelId: 'important',
    isQuietAtNight: false,
    hasSms: true,
  },
  time_changed: {
    app: 'passenger',
    channelId: 'important',
    isQuietAtNight: false,
    hasSms: true,
  },
  trip_full: { app: 'passenger', channelId: 'trip', isQuietAtNight: true, hasSms: true },
  seat_changed: { app: 'passenger', channelId: 'trip', isQuietAtNight: true, hasSms: true },
  rider_booked: { app: 'passenger', channelId: 'trip', isQuietAtNight: false, hasSms: true },
  // SMS о вопросе идёт по часам, а не вместо push (CONF-2)
  ride_confirm: { app: 'passenger', channelId: 'important', isQuietAtNight: false, hasSms: false },
  driver_confirm: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: false },
  short_trip: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: false },
  short_agreed: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: true },
  short_surcharge: {
    app: 'passenger',
    channelId: 'important',
    isQuietAtNight: false,
    hasSms: true,
  },
  short_wait: { app: 'passenger', channelId: 'important', isQuietAtNight: false, hasSms: true },
  no_driver_alert: {
    app: 'passenger',
    channelId: 'important',
    isQuietAtNight: false,
    hasSms: true,
  },
  no_driver_choice: {
    app: 'passenger',
    channelId: 'important',
    isQuietAtNight: false,
    hasSms: true,
  },
  time_offer: { app: 'passenger', channelId: 'important', isQuietAtNight: false, hasSms: true },
  request_closed: { app: 'passenger', channelId: 'important', isQuietAtNight: false, hasSms: true },
  driver_cancelled: {
    app: 'passenger',
    channelId: 'important',
    isQuietAtNight: false,
    hasSms: true,
  },
  request_released: {
    app: 'passenger',
    channelId: 'important',
    isQuietAtNight: false,
    hasSms: true,
  },
  driver_arrived: { app: 'passenger', channelId: 'important', isQuietAtNight: false, hasSms: true },
  in_car: { app: 'passenger', channelId: 'important', isQuietAtNight: false, hasSms: true },
  passenger_waiting: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: true },
  cancelled_by_staff: {
    app: 'passenger',
    channelId: 'important',
    isQuietAtNight: false,
    hasSms: true,
  },
  trip_assigned: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: true },
  trip_reassigned: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: true },
  trip_closed: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: true },
  trip_lost: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: true },
  driver_blocked: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: true },
  driver_unblocked: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: true },
  passenger_restricted: {
    app: 'passenger',
    channelId: 'important',
    isQuietAtNight: true,
    hasSms: false,
  },
  passenger_left: { app: 'driver', channelId: 'trip', isQuietAtNight: false, hasSms: false },
  seat_taken: { app: 'driver', channelId: 'trip', isQuietAtNight: true, hasSms: false },
  group_ready: { app: 'driver', channelId: 'groups', isQuietAtNight: true, hasSms: false },
  riders_found: { app: 'driver', channelId: 'trip', isQuietAtNight: true, hasSms: false },
  commission_change: {
    app: 'driver',
    channelId: 'important',
    isQuietAtNight: false,
    hasSms: false,
  },
  document_result: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: true },
} as const satisfies Record<string, NoticeType>;

export type NoticeName = keyof typeof NOTICES;
export const isNotice = (type: string): type is NoticeName => Object.hasOwn(NOTICES, type);
