import { createHmac, timingSafeEqual } from 'node:crypto';

const STEP_SEC = 30;
const DIGITS = 6;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 6238 с SHA-1, 30 секунд и 6 цифр: другого часть приложений не понимает. */
export function totpAt(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac('sha1', secret).update(counter).digest();
  const offset = (hash[hash.length - 1] ?? 0) & 15;
  const number = (hash.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS;
  return String(number).padStart(DIGITS, '0');
}

export const stepOf = (at: Date) => Math.floor(at.getTime() / 1000 / STEP_SEC);

/** Номер шага, которому подошёл код. Соседние тоже: часы телефона бывают неточны. */
export function matchTotp(secret: Buffer, code: string, now: Date): number | null {
  const current = stepOf(now);
  const given = Buffer.from(code);
  return (
    [current, current - 1, current + 1].find((step) => {
      const expected = Buffer.from(totpAt(secret, step));
      return expected.length === given.length && timingSafeEqual(expected, given);
    }) ?? null
  );
}

export function toBase32(data: Buffer): string {
  const bits = [...data].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  return (bits.match(/.{1,5}/g) ?? [])
    .map((five) => BASE32[Number.parseInt(five.padEnd(5, '0'), 2)])
    .join('');
}

export function totpUri(secret: Buffer, login: string, issuer: string): string {
  const [name, account] = [encodeURIComponent(issuer), encodeURIComponent(login)];
  return `otpauth://totp/${name}:${account}?secret=${toBase32(secret)}&issuer=${name}`;
}
