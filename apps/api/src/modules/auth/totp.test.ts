import { expect, it } from 'vitest';
import { matchTotp, toBase32, totpAt, totpUri } from './totp.js';

const secret = Buffer.from('12345678901234567890');

it('коды совпадают с примерами из RFC 6238', () => {
  // в RFC восемь цифр, у нас последние шесть
  for (const [seconds, code] of [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ] as const)
    expect(totpAt(secret, Math.floor(seconds / 30))).toBe(code);
});

it('подходит соседний код, но не дальше: часы телефона отстают', () => {
  const now = new Date(1111111111_000);
  const step = Math.floor(1111111111 / 30);
  for (const shift of [-1, 0, 1])
    expect(matchTotp(secret, totpAt(secret, step + shift), now)).toBe(step + shift);
  for (const shift of [-2, 2])
    expect(matchTotp(secret, totpAt(secret, step + shift), now)).toBeNull();
});

it('секрет и адрес для QR', () => {
  expect(toBase32(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  expect(totpUri(secret, 'admin', 'Моё такси')).toBe(
    `otpauth://totp/${encodeURIComponent('Моё такси')}:admin?secret=${toBase32(secret)}&issuer=${encodeURIComponent('Моё такси')}`,
  );
});
