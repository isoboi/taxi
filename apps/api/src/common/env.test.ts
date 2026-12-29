import { describe, expect, it } from 'vitest';
import { testEnv } from '../../test/app.js';
import { parseEnv } from './env.js';

const production = {
  ...testEnv,
  NODE_ENV: 'production',
  JWT_SECRET: 'a'.repeat(32),
  STAFF_JWT_SECRET: 'b'.repeat(32),
  OTP_PROVIDER: 'live',
  TELEGRAM_GATEWAY_TOKEN: 'token',
  SMS_PROVIDER: 'osonsms',
  SMS_API_URL: 'https://sms.example',
  SMS_API_KEY: 'key',
  SMS_LOGIN: 'taxi',
  SMS_SENDER: 'taxi',
  PUSH_PROVIDER: 'expo',
};

it('правильные переменные проходят, порт по умолчанию 3000', () => {
  expect(parseEnv(testEnv).PORT).toBe(3000);
  expect(parseEnv(production).NODE_ENV).toBe('production');
});

it('перечисляет всё, чего не хватает, сразу. Пустая строка значит «не задана»', () => {
  const env = { ...testEnv, DATABASE_URL: '', REDIS_URL: undefined };
  expect(() => parseEnv(env)).toThrow(/DATABASE_URL: не задана[\s\S]*REDIS_URL: не задана/);
});

it('не показывает значения', () => {
  expect(() => parseEnv({ ...testEnv, FILES_KEY: 'очень-секретно' })).toThrow(
    /^(?![\s\S]*очень-секретно)[\s\S]*FILES_KEY/,
  );
});

it.each([
  ['STAFF_JWT_SECRET', { STAFF_JWT_SECRET: testEnv.JWT_SECRET }],
  ['TELEGRAM_GATEWAY_TOKEN', { OTP_PROVIDER: 'live' }],
  ['SMS_API_KEY', { SMS_PROVIDER: 'osonsms' }],
  ['SMS_LOGIN', { SMS_PROVIDER: 'osonsms' }],
  ['SMS_PROVIDER', { SMS_PROVIDER: 'неизвестный' }],
])('%s: связанные переменные', (name, extra) => {
  expect(() => parseEnv({ ...testEnv, ...extra })).toThrow(name);
});

describe('боевой сервер', () => {
  it.each(['OTP_PROVIDER', 'SMS_PROVIDER', 'PUSH_PROVIDER'])('%s=console запрещён', (name) => {
    expect(() => parseEnv({ ...production, [name]: 'console' })).toThrow(name);
  });

  it('ключи для разработки не подходят', () => {
    expect(() => parseEnv({ ...production, JWT_SECRET: 'коротко' })).toThrow('JWT_SECRET');
    const FILES_KEY = Buffer.from('dev-only-key-not-for-production!').toString('base64');
    expect(() => parseEnv({ ...production, FILES_KEY })).toThrow('FILES_KEY');
  });
});
