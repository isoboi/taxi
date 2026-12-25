import { expect, it } from 'vitest';
import { messages } from './index.js';

function keys(node: object, prefix = ''): string[] {
  return Object.entries(node)
    .filter(([key]) => key !== '_review')
    .flatMap(([key, value]) =>
      typeof value === 'object' && value !== null
        ? keys(value, `${prefix}${key}.`)
        : [`${prefix}${key}`],
    )
    .sort();
}

it('в ru.json и tg.json одинаковые ключи', () => {
  expect(keys(messages.tg)).toEqual(keys(messages.ru));
});
