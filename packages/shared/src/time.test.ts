import { expect, it } from 'vitest';
import { addDays, serviceDay, serviceMinutes, toMinutes, toTime } from './time.js';

it('день меняется в полночь по Душанбе, а не по UTC', () => {
  expect(serviceDay(new Date('2026-12-28T18:59:59.999Z'))).toBe('2026-12-28');
  expect(serviceDay(new Date('2026-12-28T19:00:00Z'))).toBe('2026-12-29');
});

it('минуты считаем от полуночи по Душанбе', () => {
  expect(serviceMinutes(new Date('2026-12-28T18:59:59Z'))).toBe(23 * 60 + 59);
  expect(serviceMinutes(new Date('2026-12-28T19:00:00Z'))).toBe(0);
});

it('дни складываются через конец года', () => {
  expect(addDays('2026-12-29', 14)).toBe('2027-01-12');
});

it('время туда и обратно', () => {
  expect(toMinutes('09:30')).toBe(570);
  expect(toTime(570)).toBe('09:30');
});
