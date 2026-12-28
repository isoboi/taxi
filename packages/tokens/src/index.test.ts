import { expect, it } from 'vitest';
import { type ColorName, themes } from './index.js';

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

// текст и фон, на котором он бывает
const texts: [ColorName, ColorName][] = [
  ['text', 'bg'],
  ['text', 'card'],
  ['text', 'soft'],
  ['text', 'seatTaken'],
  ['muted', 'bg'],
  ['muted', 'card'],
  ['muted', 'well'],
  ['onHeader', 'header'],
  ['onHeaderMuted', 'header'],
  ['onAccent', 'accent'],
  ['onSelected', 'selected'],
  ['onDanger', 'danger'],
  ['holdText', 'holdBg'],
  ['okText', 'okBg'],
  ['waitText', 'waitBg'],
  ['errorText', 'errorBg'],
  ['dangerText', 'card'],
  ['focus', 'card'],
  ['focus', 'bg'],
];
// рамка, без которой непонятно, где нажимать. holdLine тут нет: место «выбирают» не нажимается
const shapes: [ColorName, ColorName][] = [['seatLine', 'card']];

for (const [name, colors] of Object.entries(themes)) {
  it.each(texts)(`${name}: %s читается на %s`, (text, background) => {
    expect(contrast(colors[text], colors[background])).toBeGreaterThanOrEqual(4.5);
  });
  it.each(shapes)(`${name}: рамка %s видна на %s`, (line, background) => {
    expect(contrast(colors[line], colors[background])).toBeGreaterThanOrEqual(3);
  });
}
