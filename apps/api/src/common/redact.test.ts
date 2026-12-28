import { expect, it } from 'vitest';
import { redact } from './redact.js';

it('прячет телефон и пароль базы, но не id и время', () => {
  expect(redact('phone: "+992900001234", 992900001234')).toBe('phone: "***34", ***34');
  expect(redact('postgresql://taxi:secret@db:5432/taxi')).toBe(
    'postgresql://taxi:***@db:5432/taxi',
  );
  const safe = '019b6e2a-1111-7000-8000-000000000001 2026-12-28T05:00:00.000Z';
  expect(redact(safe)).toBe(safe);
});
