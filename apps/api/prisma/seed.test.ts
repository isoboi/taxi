import { readFileSync } from 'node:fs';
import { settingsSchema } from '@taxi/shared';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { verifyPassword } from '../src/common/password.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createDatabase } from '../test/database.js';
import { settings } from './seed-data.js';
import { seed } from './seed-run.js';

const now = new Date('2026-12-28T00:00:00Z');
let prisma: PrismaClient;

beforeAll(async () => {
  ({ prisma } = await createDatabase());
});
afterAll(() => prisma.$disconnect());

const counts = async () => ({
  cities: await prisma.city.count(),
  places: await prisma.meetingPlace.count(),
  routes: await prisma.route.count(),
  settings: await prisma.setting.count(),
  staff: await prisma.staff.count(),
  rules: await prisma.commissionRule.count(),
  users: await prisma.user.count(),
  approved: await prisma.driver.count({ where: { status: 'approved', blocks: { none: {} } } }),
  pending: await prisma.driver.count({ where: { status: 'pending' } }),
  blocked: await prisma.driver.count({ where: { blocks: { some: { endsAt: { gt: now } } } } }),
});

const base = { cities: 2, places: 2, routes: 2, settings: 46, staff: 1, rules: 1 };

it('без данных для разработки людей нет', async () => {
  await seed(prisma, { adminPassword: 'первый', withDevData: false, now });
  expect(await counts()).toEqual({ ...base, users: 0, approved: 0, pending: 0, blocked: 0 });
});

it('повторный запуск ничего не задваивает и не перезаписывает', async () => {
  await prisma.setting.update({ where: { key: 'seat_hold_sec' }, data: { value: 240 } });
  await prisma.route.updateMany({ data: { priceBack: 16000 } });
  for (let i = 0; i < 2; i++) {
    await seed(prisma, { adminPassword: 'второй', withDevData: true, now });
  }
  expect(await counts()).toEqual({ ...base, users: 30, approved: 8, pending: 1, blocked: 1 });

  const hold = await prisma.setting.findUniqueOrThrow({ where: { key: 'seat_hold_sec' } });
  expect(hold.value).toBe(240);
  expect(await prisma.route.count({ where: { priceBack: 16000 } })).toBe(2);
  const admin = await prisma.staff.findUniqueOrThrow({ where: { login: 'admin' } });
  expect(await verifyPassword('первый', admin.passwordHash)).toBe(true);
});

it('настройки совпадают с таблицей в docs/02', () => {
  expect(settingsSchema.strict().parse(settings)).toEqual(settings);
  const doc = readFileSync(new URL('../../../docs/02-business-rules.md', import.meta.url), 'utf8');
  const table = doc.slice(doc.indexOf('## 1. '), doc.indexOf('## 2. '));
  const expected = new Map<string, string>();
  for (const line of table.split(/\r?\n/).filter((row) => row.startsWith('| `'))) {
    const [, keys = '', values = ''] = line.split('|');
    const names = [...keys.matchAll(/`(\w+)`/g)].map((match) => match[1] ?? '');
    const parts = names.length > 1 ? values.split(' / ') : [values];
    names.forEach((name, i) => expected.set(name, (parts[i] ?? '').trim()));
  }
  expect(Object.keys(settings).sort()).toEqual([...expected.keys()].sort());
  for (const [key, value] of Object.entries(settings)) {
    const text =
      value === null ? 'задать' : typeof value === 'string' ? value : JSON.stringify(value);
    expect(expected.get(key)?.replaceAll(/[\s"]/g, ''), key).toBe(text.replaceAll('"', ''));
  }
});
