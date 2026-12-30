import { expect, it } from 'vitest';
import { decisionReasons } from './admin.js';
import { format, messages } from './index.js';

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

it('в переводе те же подстановки, что в русском тексте', () => {
  const slots = (node: unknown): unknown =>
    typeof node === 'string'
      ? [...node.matchAll(/\{\w+\}/g)].map(([slot]) => slot).sort()
      : Object.fromEntries(
          Object.entries(node as object)
            .filter(([key]) => key !== '_review')
            .map(([key, value]) => [key, slots(value)]),
        );
  expect(slots(messages.tg)).toEqual(slots(messages.ru));
});

it('готовые причины модератора есть на обоих языках', () => {
  expect(keys(decisionReasons.tg)).toEqual(keys(decisionReasons.ru));
});

it('format подставляет значения', () => {
  expect(format('С {from} до {to}', { from: '08:00', to: 0 })).toBe('С 08:00 до 0');
  expect(format('Осталось {time}', {})).toBe('Осталось {time}');
});
