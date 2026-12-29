import { expect, it } from 'vitest';
import { windowFor } from './matching.js';

const [dayStart, dayEnd] = [4 * 60, 20 * 60];
const nine = 9 * 60;

it('TIME-1: сдвиг действует в обе стороны', () => {
  expect(windowFor(nine, 'min60', dayStart, dayEnd)).toEqual({ start: 480, end: 600 });
  expect(windowFor(nine, 'min30', dayStart, dayEnd)).toEqual({ start: 510, end: 570 });
  expect(windowFor(nine, 'exact', dayStart, dayEnd)).toEqual({ start: nine, end: nine });
  expect(windowFor(nine, 'any', dayStart, dayEnd)).toEqual({ start: dayStart, end: dayEnd });
});

it('TIME-1: промежуток не выходит за границы дня', () => {
  expect(windowFor(dayStart, 'min60', dayStart, dayEnd)).toEqual({ start: 240, end: 300 });
  expect(windowFor(dayEnd, 'min30', dayStart, dayEnd)).toEqual({ start: 1170, end: 1200 });
});
