import { expect, it } from 'vitest';
import { isOlder } from './settings.js';

it.each([
  ['1.2.3', '1.2.3', false],
  ['1.2.2', '1.2.3', true],
  // по числам, а не по буквам
  ['1.10.0', '1.9.0', false],
  ['1.9.9', '2.0.0', true],
  ['2.0.0', '1.9.9', false],
  ['unknown', '0.0.1', true],
  [undefined, '0.0.1', true],
  [undefined, '0.0.0', false],
])('версия %s при нужной %s: старая %s', (current, min, old) => {
  expect(isOlder(current, min)).toBe(old);
});
