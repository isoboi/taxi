import {
  addDays,
  atDushanbe,
  serviceDay,
  type Settings,
  type Shift,
  toMinutes,
  type Window,
  windowFor,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { isNight } from '../../common/night.js';

// Подбор считает в целых минутах: docs/06-matching-and-timers.md, раздел 2

export const MINUTE_MS = 60_000;
export const toMinute = (at: Date) => Math.floor(at.getTime() / MINUTE_MS);
export const toDate = (minute: number) => new Date(minute * MINUTE_MS);
export const toWindow = (row: { windowStart: Date; windowEnd: Date }): Window => ({
  start: toMinute(row.windowStart),
  end: toMinute(row.windowEnd),
});
export const dayOf = (row: { serviceDate: Date }) => row.serviceDate.toISOString().slice(0, 10);

/** Раньше этого выезд не назначаем. Вверх: «сейчас» 10:00:30 плюс 30 минут это уже не 10:30. */
export const earliestDeparture = (now: Date, settings: Settings) =>
  Math.ceil(now.getTime() / MINUTE_MS) + settings.min_lead_min;

export const dayWindow = (day: string, settings: Settings): Window => ({
  start: toMinute(atDushanbe(day, toMinutes(settings.day_start))),
  end: toMinute(atDushanbe(day, toMinutes(settings.day_end))),
});

/** Дни, на которые можно искать и оставлять заявку. */
export function requireBookable(day: string, now: Date, settings: Settings): void {
  const today = serviceDay(now);
  if (day < today || day > addDays(today, settings.booking_days_ahead))
    throw new AppError('VALIDATION', { fields: [{ path: 'date', code: 'custom' }] });
}

/** TIME-1: желаемое время и промежуток заявки. */
export function wantedTime(
  day: string,
  { time, shift }: { time: string; shift: Shift },
  path: string,
  settings: Settings,
): { wantedAt: number; window: Window } {
  const { start, end } = dayWindow(day, settings);
  const wantedAt = toMinute(atDushanbe(day, toMinutes(time)));
  if (wantedAt < start || wantedAt > end)
    throw new AppError('VALIDATION', { fields: [{ path, code: 'custom' }] });
  return { wantedAt, window: windowFor(wantedAt, shift, start, end) };
}

/**
 * CONF-1, CONF-9: когда спрашиваем о выезде. Ночью люди спят, поэтому о раннем спрашиваем
 * накануне вечером. Кто сел или взял поездку позже, уже подтвердил (CONF-5).
 */
export function askAt(
  departsAt: Date,
  settings: Settings,
  beforeMin = settings.confirm_before_min,
): Date {
  const at = new Date(departsAt.getTime() - beforeMin * MINUTE_MS);
  if (!isNight(at, settings)) return at;
  const evening = toMinutes(settings.confirm_evening_at);
  const today = atDushanbe(serviceDay(at), evening);
  return today <= at ? today : atDushanbe(addDays(serviceDay(at), -1), evening);
}

/** Пора ли спрашивать. Повод появился уже ночью: до обычного срока не будим. */
export function isTimeToAsk(
  departsAt: Date,
  now: Date,
  settings: Settings,
  beforeMin = settings.confirm_before_min,
): boolean {
  if (now < askAt(departsAt, settings, beforeMin)) return false;
  return !isNight(now, settings) || now.getTime() >= departsAt.getTime() - beforeMin * MINUTE_MS;
}
