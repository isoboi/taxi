import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  type AdminDriver,
  adminDriverSchema,
  adminDriversPageSchema,
  apiErrorSchema,
  auditPageSchema,
  type StaffRole,
  staffAccessSchema,
  staffSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Controller, Get } from '@nestjs/common';
import { id as seedId } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import { type AdminReply, askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { FileStorage } from '../files/file-storage.js';

const NOW = new Date('2030-01-10T12:00:00+05:00');
/** На проверке в начальных данных. */
const WAITING = seedId(8, 9);
const NOBODY = randomUUID();

@Controller('admin/forgotten')
class ForgottenController {
  @Get()
  get() {
    return { secret: true };
  }
}

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let dir: string;
const workers = {} as Record<StaffRole, Worker>;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOW });
  dir = await mkdtemp(join(tmpdir(), 'taxi-admin-'));
  server = await startApp(
    { DATABASE_URL: database.url, FILES_DIR: dir },
    { controllers: [ForgottenController] },
  );
  server.clock.set(NOW);
  people = await createPeople(server, prisma, 90);
  for (const role of ['dispatcher', 'moderator', 'admin'] as const)
    workers[role] = await signInStaff(server, prisma, role);
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
  await rm(dir, { recursive: true });
});
beforeEach(() => server.clock.set(NOW));

const as = (role: StaffRole, method: string, path: string, body?: object) =>
  askAdmin(server, workers[role].cookie, method, path, body);
const code = ({ json }: AdminReply) => apiErrorSchema.parse(json).code;
const driver = (reply: AdminReply): AdminDriver => {
  expect(reply).toMatchObject({ status: 200 });
  return adminDriverSchema.parse(reply.json);
};
const get = async (id: string, role: StaffRole = 'moderator') =>
  driver(await as(role, 'GET', `/drivers/${id}`));
const seen = (view: AdminDriver) => ({
  documents: (view.documents ?? []).flatMap(({ id }) => id ?? []),
  plate: view.vehicle?.plate ?? '',
});
const audit = async (query = '') =>
  auditPageSchema.parse((await as('admin', 'GET', `/audit${query}`)).json);

/** Анкета на проверке с настоящими файлами. */
async function applicant(): Promise<{ who: Person; id: string }> {
  const who = people.next();
  const storage = server.app.get(FileStorage);
  const types = [
    'passport',
    'driver_license',
    'taxi_license',
    'vehicle_docs',
    'selfie',
    'vehicle_photo',
  ] as const;
  const documents = [];
  for (const type of types)
    documents.push({
      type,
      fileKey: await storage.save(Buffer.from(`снимок ${type}`)),
      number: type === 'passport' ? 'A00998877' : null,
      expiresAt: type === 'selfie' || type === 'vehicle_photo' ? null : new Date('2031-01-01'),
    });
  const { id } = await prisma.driver.create({
    data: {
      userId: who.id,
      status: 'pending',
      vehicles: { create: { plate: `ADM${who.phone.slice(-4)}`, model: 'Opel', color: 'белый' } },
      documents: { create: documents },
    },
  });
  return { who, id };
}

describe('роли', () => {
  const ALL = ['dispatcher', 'moderator', 'admin'];
  /** Метод, кому можно, тело. Пути с NOBODY: пустили, но такого нет. */
  const TABLE: [string, string, string[], object?][] = [
    ['GET', '/drivers', ALL],
    ['GET', '/drivers/:id', ALL],
    [
      'POST',
      '/drivers/:id/decision',
      ['moderator', 'admin'],
      { decision: 'approve', documents: [NOBODY], plate: 'X' },
    ],
    ['POST', '/drivers/:id/reopen', ['dispatcher', 'admin']],
    ['GET', '/files/:key', ['moderator', 'admin']],
    ['GET', '/staff', ['admin']],
    ['POST', '/staff', ['admin'], { login: '!', name: '', role: 'admin' }],
    ['PATCH', '/staff/:id', ['admin'], { name: 'Кто-то' }],
    ['POST', '/staff/:id/reset', ['admin'], { reason: 'Проверка' }],
    ['GET', '/audit', ['admin']],
    ['GET', '/cities', ALL],
    ['POST', '/cities', ['admin'], { name: '' }],
    ['PATCH', '/cities/:id', ['admin'], { isActive: true }],
    ['GET', '/routes', ALL],
    ['POST', '/routes', ['admin'], { fromCityId: NOBODY }],
    ['PATCH', '/routes/:id', ['admin'], { isActive: true }],
    ['GET', '/meeting-places', ALL],
    ['POST', '/meeting-places', ['admin'], { cityId: NOBODY }],
    ['PATCH', '/meeting-places/:id', ['admin'], { name: { ru: 'А', tg: 'А' } }],
    ['GET', '/attention', ALL],
    ['GET', '/summary', ALL],
    ['POST', '/attention/:type/:id/take', ['dispatcher', 'admin']],
    ['DELETE', '/attention/:type/:id/take', ['dispatcher', 'admin']],
    ['POST', '/requests/search', ['dispatcher', 'admin'], { seats: 0 }],
    ['POST', '/requests', ['dispatcher', 'admin'], { car: 'new' }],
    ['POST', '/trips/:id/hold', ['dispatcher', 'admin'], { seats: [1] }],
    ['DELETE', '/trips/:id/hold', ['dispatcher', 'admin']],
    ['GET', '/blocks', ALL],
    ['POST', '/blocks/:id/lift', ['admin'], { reason: 'ошибка' }],
    ['POST', '/no-shows/:id/remove', ['dispatcher', 'admin'], { reason: 'ошибка' }],
    ['POST', '/questions/:id/answer', ['dispatcher', 'admin'], { answer: 'yes' }],
    ['GET', '/complaints', ALL],
    ['PATCH', '/complaints/:id', ['dispatcher', 'admin'], { status: 'open' }],
    ['POST', '/live', ALL],
    ['POST', '/trips/search', ALL, {}],
    ['GET', '/trips/:id', ALL],
    [
      'POST',
      '/trips/:id/assign-driver',
      ['dispatcher', 'admin'],
      { driverId: NOBODY, currentDriverId: null },
    ],
    ['POST', '/trips/:id/cancel', ['dispatcher', 'admin'], { reason: 'ошибка' }],
    ['POST', '/requests/:id/release', ['dispatcher', 'admin'], { reason: 'ошибка' }],
    ['GET', '/commission-rules', ['admin']],
    ['POST', '/commission-rules', ['admin'], { scope: 'general' }],
    ['GET', '/ledger', ['admin']],
    ['POST', '/ledger/correction', ['admin'], { driverId: NOBODY, amount: 0 }],
    ['POST', '/users/search', ['dispatcher', 'admin'], { phone: '1' }],
    ['DELETE', '/users/:id', ['dispatcher', 'admin'], { reason: 'просил по телефону' }],
    ['GET', '/sos', ALL],
    ['PATCH', '/sos/:id', ['dispatcher', 'admin'], { resolution: 'помогли' }],
  ];

  it.each(TABLE)('%s /admin%s: только %j', async (method, path, allowed, body) => {
    const url = path.replace(/:\w+/, NOBODY);
    for (const role of ALL as StaffRole[]) {
      const { status } = await as(role, method, url, body);
      if (allowed.includes(role)) expect([200, 204, 400, 404], role).toContain(status);
      else expect(status, role).toBe(403);
    }
    expect((await askAdmin(server, null, method, url, body)).status).toBe(401);
    // вход пассажира в админку не пускает
    const { access } = people.next();
    const headers = { Origin: 'http://localhost:4200', Authorization: `Bearer ${access}` };
    expect((await askAdmin(server, null, method, url, body, headers)).status).toBe(401);
  });

  it('в таблице выше есть каждый метод админки', () => {
    interface Layer {
      route?: { path: string; methods: Record<string, boolean> };
    }
    const express = (server.app as NestExpressApplication).getHttpAdapter().getInstance() as {
      router: { stack: Layer[] };
    };
    const real = express.router.stack.flatMap(({ route }) =>
      route?.path.startsWith('/v1/admin/') && !/\/(auth|forgotten)/.test(route.path)
        ? Object.keys(route.methods).map((one) => `${one.toUpperCase()} ${route.path.slice(9)}`)
        : [],
    );
    expect(real.sort()).toEqual(TABLE.map(([method, path]) => `${method} ${path}`).sort());
  });

  it('забыли указать роли: закрыто для всех, даже для администратора', async () => {
    for (const role of ALL as StaffRole[])
      expect(code(await as(role, 'GET', '/forgotten'))).toBe('FORBIDDEN');
    const reply = await call(server, people.next(), 'GET', '/admin/forgotten');
    expect(reply.status).toBe(401);
  });

  it('роль и выключение действуют сразу, включили снова: старый вход не ожил', async () => {
    const worker = await signInStaff(server, prisma, 'moderator');
    const files = () => askAdmin(server, worker.cookie, 'GET', `/files/${NOBODY}`);
    expect((await files()).status).toBe(404);
    await as('admin', 'PATCH', `/staff/${worker.id}`, { role: 'dispatcher' });
    expect((await files()).status).toBe(403);
    await as('admin', 'PATCH', `/staff/${worker.id}`, {
      isActive: false,
      reason: 'Уволился',
    });
    expect((await files()).status).toBe(401);
    await as('admin', 'PATCH', `/staff/${worker.id}`, { isActive: true });
    expect((await files()).status).toBe(401);
  });
});

describe('водители', () => {
  it('на проверке: ждёт анкета и новый снимок одобренного, давние сверху', async () => {
    const { id } = await applicant();
    const updated = seedId(8, 1);
    await prisma.driverDocument.create({
      data: { driverId: updated, type: 'selfie', fileKey: randomUUID(), createdAt: NOW },
    });
    const page = adminDriversPageSchema.parse(
      (await as('moderator', 'GET', '/drivers?status=waiting')).json,
    );
    const ids = page.items.map((one) => one.id);
    expect(ids).toEqual(expect.arrayContaining([updated, WAITING, id]));
    expect(ids).toEqual([...ids].sort());
    expect(page.items.every(({ isWaiting }) => isWaiting)).toBe(true);
  });

  it('поиск по имени, телефону и номеру машины, страницы без повторов', async () => {
    const { who, id } = await applicant();
    const find = async (text: string) =>
      adminDriversPageSchema
        .parse((await as('dispatcher', 'GET', `/drivers?search=${encodeURIComponent(text)}`)).json)
        .items.map((one) => one.id);
    expect(await find(who.name.toUpperCase())).toContain(id);
    expect(await find(who.phone)).toEqual([id]);
    expect(await find(`adm ${who.phone.slice(-4)}`)).toEqual([id]);
    expect(await find('нет такого')).toEqual([]);

    const all: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page = adminDriversPageSchema.parse(
        (await as('admin', 'GET', `/drivers?limit=4${cursor && `&cursor=${cursor}`}`)).json,
      );
      all.push(...page.items.map((one) => one.id));
      cursor = page.nextCursor;
    }
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(await prisma.driver.count());
  });

  it('диспетчер не видит снимков, номеров и сроков документов', async () => {
    const { id } = await applicant();
    const full = await get(id);
    expect(full.documents?.[0]).toMatchObject({ type: 'passport', number: 'A00998877' });
    const reply = await as('dispatcher', 'GET', `/drivers/${id}`);
    expect(driver(reply)).toMatchObject({ documents: null, status: 'pending' });
    const text = reply.data.toString();
    expect(text).not.toContain('A00998877');
    expect(text).not.toContain('2031-01-01');
    expect(text).not.toContain(full.documents?.[0]?.fileKey ?? '-');
  });

  it('DOC-5: отказ, диспетчер разрешил снова. Журнал: кто, что было и стало', async () => {
    const { who, id } = await applicant();
    const body = { decision: 'reject', reason: 'Чужие права', ...seen(await get(id)) };
    const rejected = driver(await as('moderator', 'POST', `/drivers/${id}/decision`, body));
    expect(rejected).toMatchObject({ status: 'rejected', reason: 'Чужие права' });
    // второй модератор смотрел старую анкету
    expect(code(await as('admin', 'POST', `/drivers/${id}/decision`, body))).toBe(
      'DOCUMENTS_CHANGED',
    );
    const reopened = driver(await as('dispatcher', 'POST', `/drivers/${id}/reopen`));
    expect(reopened).toMatchObject({ status: 'draft', documents: null });
    expect((await call(server, who, 'GET', '/driver/me')).json).toMatchObject({ status: 'draft' });

    const { items } = await audit(`?entity=Driver&entityId=${id}`);
    expect(items).toMatchObject([
      {
        action: 'driver.reopen',
        staff: { id: workers.dispatcher.id },
        before: { status: 'rejected' },
        after: { status: 'draft' },
      },
      {
        action: 'driver.reject',
        staff: { id: workers.moderator.id, name: 'Сотрудник moderator' },
        before: { status: 'pending', documents: { passport: 'pending' } },
        after: { status: 'rejected' },
        reason: 'Чужие права',
      },
    ]);
    expect(JSON.stringify(items)).not.toContain('A00998877');
  });

  it('одобрение: повтор с тем же ключом делает одну запись, неудача не делает ни одной', async () => {
    const { id } = await applicant();
    const view = await get(id);
    const send = (body: object, key = randomUUID()) =>
      askAdmin(server, workers.moderator.cookie, 'POST', `/drivers/${id}/decision`, body, {
        Origin: 'http://localhost:4200',
        'Idempotency-Key': key,
      });
    const old = { decision: 'approve', ...seen(view), plate: 'СТАРЫЙ' };
    expect(code(await send(old))).toBe('DOCUMENTS_CHANGED');
    const [body, key] = [{ decision: 'approve', ...seen(view) }, randomUUID()];
    const replies = await Promise.all([send(body, key), send(body, key)]);
    for (const reply of replies)
      expect(driver(reply)).toMatchObject({ status: 'approved', closedBy: null });
    expect((await audit(`?entityId=${id}`)).items.map(({ action }) => action)).toEqual([
      'driver.approve',
    ]);
  });

  it('нужен новый снимок: причина в журнале', async () => {
    const { id } = await applicant();
    const retake = [{ type: 'selfie', reason: 'Лицо не видно' }];
    const body = { decision: 'needs_photo', retake, ...seen(await get(id)) };
    const view = driver(await as('moderator', 'POST', `/drivers/${id}/decision`, body));
    expect(view.status).toBe('needs_photo');
    expect((await audit(`?entityId=${id}`)).items[0]?.reason).toBe('selfie: Лицо не видно');
  });

  it('снимок открывается, каждый просмотр в журнале', async () => {
    const { id } = await applicant();
    const passport = (await get(id)).documents?.[0];
    const path = `/files/${passport?.fileKey ?? ''}`;
    for (let i = 0; i < 2; i++) {
      const reply = await as('moderator', 'GET', path);
      expect(reply.data.toString()).toBe('снимок passport');
      expect(reply.headers.get('content-type')).toBe('image/jpeg');
      expect(reply.headers.get('cache-control')).toBe('private, no-store');
    }
    expect((await as('dispatcher', 'GET', path)).status).toBe(403);
    const { items } = await audit(`?entityId=${passport?.id ?? ''}`);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      action: 'file.view',
      staff: { id: workers.moderator.id },
      after: { driverId: id, type: 'passport' },
    });
    expect(server.logs.join('\n')).not.toContain(passport?.fileKey);
  });
});

describe('сотрудники', () => {
  const create = (login: string, role: StaffRole = 'moderator') =>
    as('admin', 'POST', '/staff', { login, name: 'Фаррух', role });

  it('новый: временный пароль один раз, логин не повторяется', async () => {
    const reply = await create('Farrukh.1');
    expect(reply.status).toBe(201);
    const { staff, temporaryPassword } = staffAccessSchema.parse(reply.json);
    expect(staff).toMatchObject({ login: 'farrukh.1', isActive: true, hasTotp: false });
    expect(temporaryPassword).toMatch(/^[a-z2-9]{14}$/);
    expect(code(await create('farrukh.1'))).toBe('VALIDATION');
    const listed = await as('admin', 'GET', '/staff');
    expect(listed.data.toString()).not.toMatch(/argon2|password|totpSecret/i);
    const saved = JSON.stringify(await audit()) + server.logs.join('\n');
    expect(saved).not.toContain(temporaryPassword);
  });

  it('STAFF-3: сброс закрывает входы и отключает код', async () => {
    const worker = await signInStaff(server, prisma, 'dispatcher');
    expect(code(await as('admin', 'POST', `/staff/${worker.id}/reset`, {}))).toBe('VALIDATION');
    const reply = await as('admin', 'POST', `/staff/${worker.id}/reset`, {
      reason: 'Новый телефон',
    });
    expect((await audit(`?entityId=${worker.id}`)).items[0]).toMatchObject({
      action: 'staff.reset',
      reason: 'Новый телефон',
    });
    expect(staffAccessSchema.parse(reply.json).staff.hasTotp).toBe(false);
    expect((await askAdmin(server, worker.cookie, 'GET', '/drivers')).status).toBe(401);
  });

  it('STAFF-4: себя не выключить и роль с себя не снять, имя сменить можно', async () => {
    const path = `/staff/${workers.admin.id}`;
    expect(code(await as('admin', 'PATCH', path, { isActive: false }))).toBe('VALIDATION');
    const off = { isActive: false, reason: 'Ухожу' };
    expect(code(await as('admin', 'PATCH', path, off))).toBe('FORBIDDEN');
    expect(code(await as('admin', 'PATCH', path, { role: 'moderator' }))).toBe('FORBIDDEN');
    expect(code(await as('admin', 'PATCH', path, {}))).toBe('VALIDATION');
    const reply = await as('admin', 'PATCH', path, { name: 'Главный', role: 'admin' });
    expect(staffSchema.parse(reply.json).name).toBe('Главный');
    const [entry] = (await audit(`?entityId=${workers.admin.id}`)).items;
    expect(entry).toMatchObject({
      before: { name: 'Сотрудник admin' },
      after: { name: 'Главный' },
    });
  });

  it('STAFF-4: два администратора выключают друг друга сразу: один остаётся', async () => {
    const [a, b] = [
      await signInStaff(server, prisma, 'admin'),
      await signInStaff(server, prisma, 'admin'),
    ];
    const off = (who: Worker, whom: Worker) =>
      askAdmin(server, who.cookie, 'PATCH', `/staff/${whom.id}`, {
        isActive: false,
        reason: 'Проверка',
      });
    const statuses = (await Promise.all([off(a, b), off(b, a)])).map(({ status }) => status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect(await prisma.staff.count({ where: { id: { in: [a.id, b.id] }, isActive: true } })).toBe(
      1,
    );
  });

  it('журнал: фильтры и страницы', async () => {
    const first = await audit('?limit=2');
    expect(first.items).toHaveLength(2);
    const second = await audit(`?limit=2&cursor=${first.nextCursor ?? ''}`);
    expect(second.items.map(({ id }) => id)).not.toContain(first.items[1]?.id);
    const later = encodeURIComponent('2030-01-11T00:00:00+05:00');
    expect((await audit(`?from=${later}`)).items).toEqual([]);
    const mine = await audit(`?action=file.view&staffId=${workers.moderator.id}`);
    expect(new Set(mine.items.map(({ action }) => action))).toEqual(new Set(['file.view']));
  });
});
