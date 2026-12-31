import { describe, expect, it } from 'vitest';
import { cleanReport, redact } from './error-report.js';

it('прячет телефон и пароль базы, но не id и время', () => {
  expect(redact('phone: "+992900001234", 992900001234')).toBe('phone: "***34", ***34');
  expect(redact('postgresql://taxi:secret@db:5432/taxi')).toBe(
    'postgresql://taxi:***@db:5432/taxi',
  );
  const safe = '019b6e2a-1111-7000-8000-000000000001 2026-12-28T05:00:00.000Z';
  expect(redact(safe)).toBe(safe);
});

const textOf = (type: string, value: string) =>
  cleanReport({ exception: { values: [{ type, value }] } }).exception.values[0]?.value;

describe('отчёт об ошибке', () => {
  it('наружу идут только разрешённые поля', () => {
    const secret = 'Алишер';
    const event = {
      event_id: 'a1',
      timestamp: 5,
      platform: 'node',
      level: 'error',
      environment: 'production',
      tags: { app: 'api' },
      message: secret,
      server_name: secret,
      request: { url: `https://x/?name=${secret}`, cookies: { taxi_staff: secret } },
      user: { ip_address: secret },
      extra: { body: secret },
      breadcrumbs: [{ message: secret }],
      contexts: { trip: { name: secret } },
      exception: {
        values: [
          {
            type: 'TypeError',
            value: 'x is not a function',
            mechanism: { type: 'generic', handled: true, data: { secret } },
            stacktrace: {
              frames: [
                {
                  filename: `https://admin/main.js?${secret}`,
                  function: 'run',
                  lineno: 7,
                  vars: { secret },
                  context_line: secret,
                },
              ],
            },
          },
        ],
      },
    };
    const report = cleanReport(event);
    expect(JSON.stringify(report)).not.toContain(secret);
    expect(report).toMatchObject({
      event_id: 'a1',
      level: 'error',
      environment: 'production',
      tags: { app: 'api' },
      exception: {
        values: [
          {
            type: 'TypeError',
            value: 'x is not a function',
            mechanism: { type: 'generic', handled: true },
            stacktrace: {
              frames: [{ filename: 'https://admin/main.js', function: 'run', lineno: 7 }],
            },
          },
        ],
      },
    });
  });

  it('в тексте нет телефона, координат, параметров адреса и присланного', () => {
    expect(textOf('Error', 'не ушло на +992900001234')).toBe('не ушло на ***34');
    expect(textOf('Error', 'точка 40.28264,69.62216')).toBe('точка ***,***');
    expect(textOf('Error', 'GET https://sms.tj/send?phone=1&msg=4821 упал')).toBe(
      'GET https://sms.tj/send упал',
    );
    expect(
      textOf('SyntaxError', `Unexpected token, "{"name":"Али"... is not valid JSON`),
    ).not.toMatch(/Али/);
    expect(textOf('Error', 'я'.repeat(1000))).toHaveLength(300);
  });

  it('текст ошибки базы скрыт целиком, у Zod поля видны', () => {
    expect(textOf('PrismaClientValidationError', 'create({ name: Алишер })')).not.toMatch(/Алишер/);
    expect(textOf('DriverAdapterError', 'invalid input: Алишер')).not.toMatch(/Алишер/);
    expect(textOf('ZodError', '[{"path":["seats"]}]')).toContain('seats');
  });

  it('пустое событие не ломает отправку', () => {
    expect(cleanReport({}).exception.values).toEqual([]);
    expect(cleanReport({ exception: { values: [{}] } }).exception.values).toHaveLength(1);
  });
});
