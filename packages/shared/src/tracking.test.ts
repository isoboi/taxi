import { expect, it } from 'vitest';
import { decodeLine, leftOfLine } from './tracking.js';

const LINE = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';

it('линия дороги: пример из описания формата', () => {
  expect(decodeLine(LINE)).toEqual([
    { lat: 38.5, lng: -120.2 },
    { lat: 40.7, lng: -120.95 },
    { lat: 43.252, lng: -126.453 },
  ]);
  expect(decodeLine('')).toEqual([]);
  // оборванный конец не ломает остальное
  expect(decodeLine(LINE.slice(0, -1))).toHaveLength(2);
});

it('сколько осталось: по ближайшему месту линии', () => {
  const line = [
    { lat: 40, lng: 69 },
    { lat: 39, lng: 69 },
    { lat: 38, lng: 69 },
  ];
  expect(leftOfLine(line, { lat: 40.1, lng: 69 })).toBe(1);
  expect(leftOfLine(line, { lat: 39.5, lng: 69.01 })).toBeCloseTo(0.75);
  expect(leftOfLine(line, { lat: 38.5, lng: 68.9 })).toBeCloseTo(0.25);
  expect(leftOfLine(line, { lat: 37, lng: 69 })).toBeCloseTo(0);
  expect(leftOfLine([], { lat: 39, lng: 69 })).toBeNull();
  expect(leftOfLine([{ lat: 40, lng: 69 }], { lat: 39, lng: 69 })).toBeNull();
});
