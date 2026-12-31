import { expect, it } from 'vitest';
import {
  percent,
  priceRange,
  splitPayment,
  parseSomoni,
  routeSeatPrices,
  somoni,
} from './pricing.js';

it('PRICE-3: «150 или 170», вся машина одной суммой', () => {
  const prices = routeSeatPrices({ priceBack: 15000, priceFront: 17000 });
  expect([1, 2, 3, 4].map((seats) => priceRange(prices, seats))).toEqual([
    { low: 15000, high: 17000 },
    { low: 30000, high: 32000 },
    { low: 45000, high: 47000 },
    { low: 62000, high: 62000 },
  ]);
});

it('PRICE-3: в машине, где спереди занято, цена одна', () => {
  expect(priceRange([15000, 15000], 1)).toEqual({ low: 15000, high: 15000 });
});

it('дирамы показываем, только когда они есть', () => {
  expect([15000, 4960, 4905, 0].map(somoni)).toEqual(['150', '49,60', '49,05', '0']);
});

it('COM-8: 620 сомони, 8%: комиссия 49,60, водителю 570,40', () => {
  expect(splitPayment(62000, 800)).toMatchObject({ commission: 4960, driver: 57040 });
  // округление до дирама, сумма сходится
  expect([800, 750, 5, 0].map(percent)).toEqual(['8', '7,5', '0,05', '0']);
  const { commission, driver } = splitPayment(15001, 333);
  expect([commission, commission + driver]).toEqual([500, 15001]);
});

it('сомони из поля ввода в дирамы и обратно без потерь', () => {
  expect(['150', ' 150,5 ', '150.50', '1,15', '0'].map(parseSomoni)).toEqual([
    15000, 15050, 15050, 115, 0,
  ]);
  expect(['', '-5', '1,234', '15о', '1 000', '1e3', ','].map(parseSomoni)).toEqual(
    Array(7).fill(null),
  );
  for (let dirams = 0; dirams < 20_000; dirams += 7)
    expect(parseSomoni(somoni(dirams))).toBe(dirams);
});
