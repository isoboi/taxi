import {
  addDays,
  type AppConfig,
  serviceDay,
  serviceMinutes,
  shiftSchema,
  toMinutes,
  type Window,
  windowFor,
} from '@taxi/shared';
import { z } from 'zod';

/** Что выбрал человек. «Завтра» так и храним: в следующий раз это снова будет завтра. */
export const choiceSchema = z.object({
  routeId: z.uuid(),
  day: z.union([z.enum(['today', 'tomorrow']), z.iso.date()]),
  /** Минуты от полуночи. */
  time: z.int(),
  shift: shiftSchema,
  seats: z.int().min(1).max(4),
});
export type Choice = z.infer<typeof choiceSchema>;

type Limits = Pick<AppConfig, 'dayStart' | 'dayEnd' | 'timeStepMin' | 'bookingDaysAhead'>;

export interface Plan {
  date: string;
  day: 'today' | 'tomorrow' | 'date';
  time: number;
  first: number;
  last: number;
  window: Window;
  /** Сегодня ещё есть время для выезда. */
  hasToday: boolean;
  firstDate: string;
  lastDate: string;
}

/**
 * leadMin: за сколько минут до выезда ещё можно.
 * Выбор приводим к тому, что возможно сейчас: время идёт, а сохранённая дата могла пройти.
 */
export function planFor(
  choice: Omit<Choice, 'routeId'>,
  limits: Limits,
  now: Date,
  leadMin = 0,
): Plan {
  const { timeStepMin: step } = limits;
  const dayStart = toMinutes(limits.dayStart);
  const dayEnd = toMinutes(limits.dayEnd);
  const last = dayStart + Math.floor((dayEnd - dayStart) / step) * step;
  // первый шаг строго позже, чем сейчас
  const passed = Math.floor((serviceMinutes(now) + leadMin - dayStart) / step) + 1;
  const firstToday = dayStart + Math.max(0, passed) * step;
  const hasToday = firstToday <= last;

  const today = serviceDay(now);
  const tomorrow = addDays(today, 1);
  const firstDate = hasToday ? today : tomorrow;
  const lastDate = addDays(today, limits.bookingDaysAhead);
  const wanted = { today, tomorrow }[choice.day] ?? choice.day;
  const date = wanted < firstDate || wanted > lastDate ? firstDate : wanted;

  const first = date === today ? firstToday : dayStart;
  const onStep = dayStart + Math.round((choice.time - dayStart) / step) * step;
  const time = Math.min(last, Math.max(first, onStep));
  return {
    date,
    day: date === today ? 'today' : date === tomorrow ? 'tomorrow' : 'date',
    time,
    first,
    last,
    window: windowFor(time, choice.shift, first, dayEnd),
    hasToday,
    firstDate,
    lastDate,
  };
}
