import { expect, it } from 'vitest';
import { serviceDay } from './time.js';

it('день меняется в полночь по Душанбе, а не по UTC', () => {
  expect(serviceDay(new Date('2026-12-28T18:59:59.999Z'))).toBe('2026-12-28');
  expect(serviceDay(new Date('2026-12-28T19:00:00Z'))).toBe('2026-12-29');
});
