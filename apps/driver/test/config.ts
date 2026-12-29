import { type AppConfig, PUBLIC_SETTINGS } from '@taxi/shared';

export const config = {
  ...Object.fromEntries(Object.keys(PUBLIC_SETTINGS).map((key) => [key, 1])),
  dayStart: '04:00',
  dayEnd: '20:00',
  dispatcherPhone: null,
  emergencyNumbers: [],
} as unknown as AppConfig;
