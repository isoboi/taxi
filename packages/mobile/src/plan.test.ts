import { toTime } from '@taxi/shared';
import { type Choice, planFor } from './plan';

const limits = { dayStart: '04:00', dayEnd: '20:00', timeStepMin: 30, bookingDaysAhead: 14 };
const nine = 9 * 60;
const plan = (choice: Partial<Choice>, at = '2026-12-29T08:10:00+05:00') => {
  const { window, time, ...rest } = planFor(
    { day: 'today', time: nine, shift: 'min60', seats: 1, ...choice },
    limits,
    new Date(at),
  );
  return { ...rest, time: toTime(time), window: `${toTime(window.start)}–${toTime(window.end)}` };
};

it('TIME-1: 09:00 и 1 час дают 08:00–10:00', () => {
  expect(plan({ day: 'tomorrow' })).toMatchObject({
    date: '2026-12-30',
    time: '09:00',
    window: '08:00–10:00',
  });
});

it('сегодня прошедшее время недоступно, и промежуток не начинается в прошлом', () => {
  expect(plan({ time: 5 * 60 })).toMatchObject({ time: '08:30', window: '08:30–09:30' });
  expect(plan({})).toMatchObject({ time: '09:00', window: '08:30–10:00' });
  expect(plan({ shift: 'any' }).window).toBe('08:30–20:00');
  // ровно 09:00: это время уже идёт
  expect(plan({}, '2026-12-29T09:00:00+05:00').time).toBe('09:30');
});

it('до начала дня сегодня доступно с day_start', () => {
  expect(plan({ time: 0 }, '2026-12-29T00:30:00+05:00').time).toBe('04:00');
});

it('на сегодня времени не осталось: предлагаем завтра', () => {
  expect(plan({}, '2026-12-29T20:00:00+05:00')).toMatchObject({
    hasToday: false,
    day: 'tomorrow',
    date: '2026-12-30',
    firstDate: '2026-12-30',
    time: '09:00',
  });
});

it('дата из календаря: не раньше сегодня и не дальше booking_days_ahead', () => {
  expect(plan({ day: '2027-01-12' })).toMatchObject({ day: 'date', date: '2027-01-12' });
  expect(plan({ day: '2027-01-13' }).date).toBe('2026-12-29');
  expect(plan({ day: '2026-12-01' })).toMatchObject({ day: 'today', date: '2026-12-29' });
  expect(plan({ day: '2026-12-30' }).day).toBe('tomorrow');
});

it('день считаем по Душанбе', () => {
  expect(plan({}, '2026-12-28T19:30:00Z').date).toBe('2026-12-29');
});

it('DRV-18: выложить машину можно не позже чем за min_lead_min', () => {
  const at = (time: string) =>
    planFor(
      { day: 'today', time: 0, shift: 'exact', seats: 1 },
      limits,
      new Date(`2026-12-29T${time}:00+05:00`),
      30,
    );
  expect(toTime(at('08:10').first)).toBe('09:00');
  expect(at('19:40')).toMatchObject({ hasToday: false, date: '2026-12-30' });
});
