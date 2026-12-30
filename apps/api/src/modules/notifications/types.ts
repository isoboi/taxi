/** Правила отправки из docs/10, разделы 1–3 и 6. */
interface NoticeType {
  app: 'passenger' | 'driver';
  /** Канал Android: приложение создаёт их с такими же именами. */
  channelId: 'important' | 'trip';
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
  seat_taken: { app: 'driver', channelId: 'trip', isQuietAtNight: true, hasSms: false },
  riders_found: { app: 'driver', channelId: 'trip', isQuietAtNight: true, hasSms: false },
  document_result: { app: 'driver', channelId: 'important', isQuietAtNight: false, hasSms: true },
} as const satisfies Record<string, NoticeType>;

export type NoticeName = keyof typeof NOTICES;
export const isNotice = (type: string): type is NoticeName => Object.hasOwn(NOTICES, type);
