import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  apiErrorSchema,
  DOCUMENT_TYPES,
  type DocumentType,
  type DriverDecision,
  type DriverView,
  driverViewSchema,
  MAX_PHOTO_BYTES,
} from '@taxi/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { id as seedId } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { FileStorage } from '../files/file-storage.js';
import { DriversService } from './drivers.service.js';

const NOW = new Date('2030-01-10T12:00:00+05:00');
const LATER = '2030-02-01';
const STAFF = randomUUID();

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let dir: string;
let photo: Buffer;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOW });
  dir = await mkdtemp(join(tmpdir(), 'taxi-files-'));
  server = await startApp({ DATABASE_URL: database.url, FILES_DIR: dir });
  server.clock.set(NOW);
  people = await createPeople(server, prisma, 60);
  photo = await picture();
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
  await rm(dir, { recursive: true });
});
beforeEach(() => server.clock.set(NOW));

let shade = 0;
/** Каждый раз другой снимок, с местом съёмки внутри. */
const picture = (width = 300, height = 200) =>
  sharp({ create: { width, height, channels: 3, background: { r: shade++ % 256, g: 9, b: 9 } } })
    .withExif({ IFD0: { Make: 'SecretPhone' }, IFD3: { GPSLatitudeRef: 'N' } })
    .jpeg()
    .toBuffer();

const drivers = () => server.app.get(DriversService);
const inTx = <T>(action: (tx: Prisma.TransactionClient) => Promise<T>) =>
  prisma.$transaction(action);

async function send(
  who: Person,
  method: string,
  path: string,
  fields: Record<string, string>,
  file: Buffer | null = photo,
  key?: string,
) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  if (file) form.append('file', new Blob([new Uint8Array(file)]), 'IMG_паспорт.jpg');
  const response = await server.fetch(`/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${who.access}`, ...(key && { 'Idempotency-Key': key }) },
    body: form,
  });
  const text = await response.text();
  return { status: response.status, text, json: JSON.parse(text) as unknown };
}
type Reply = Awaited<ReturnType<typeof call>>;
const ok = (reply: Reply): DriverView => {
  expect(reply).toMatchObject({ status: 200 });
  return driverViewSchema.parse(reply.json);
};
const fields = (reply: Reply) => {
  const { code, details } = apiErrorSchema.parse(reply.json);
  return [code, ...((details?.fields as { path: string; code: string }[]) ?? [])];
};
const code = ({ json }: Reply) => apiErrorSchema.parse(json).code;

const needsDate = (type: DocumentType) =>
  ['passport', 'driver_license', 'taxi_license'].includes(type);
const upload = (who: Person, type: DocumentType, expiresAt = LATER, key?: string) =>
  send(
    who,
    'POST',
    '/driver/documents',
    { type, ...(needsDate(type) && { expiresAt }) },
    photo,
    key,
  );
const me = async (who: Person) => ok(await call(server, who, 'GET', '/driver/me'));
const submit = (who: Person) => call(server, who, 'POST', '/driver/submit');
let plates = 1000;
const car = (plate = `${plates++}AB01`) => ({ plate, model: 'Toyota Camry', color: 'белый' });
const setCar = (who: Person, input: object = car()) =>
  call(server, who, 'PUT', '/driver/vehicle', input);
const statuses = (view: DriverView) =>
  Object.fromEntries(view.documents.map(({ type, status }) => [type, status]));
const driverId = async (who: Person) =>
  (await prisma.driver.findUniqueOrThrow({ where: { userId: who.id } })).id;

async function filled() {
  const who = people.next();
  ok(await setCar(who));
  for (const type of DOCUMENT_TYPES) ok(await upload(who, type));
  return who;
}
type Extra = DriverDecision extends infer D
  ? D extends DriverDecision
    ? Omit<D, 'documents' | 'plate'>
    : never
  : never;
/** Что модератор видит на экране, и его ответ. */
const seen = (view: DriverView) => ({
  documents: view.documents.flatMap(({ id }) => id ?? []),
  plate: view.vehicle?.plate ?? '',
});
const decide = async (who: Person, extra: Extra, view?: DriverView) => {
  const [id, shown] = [await driverId(who), view ?? (await me(who))];
  return inTx((tx) =>
    drivers().decide(tx, id, STAFF, { ...extra, ...seen(shown) } as DriverDecision),
  );
};
async function approved() {
  const who = await filled();
  ok(await submit(who));
  await decide(who, { decision: 'approve' });
  return who;
}
const open = (who: Person) => inTx((tx) => drivers().requireOpen(tx, who.id));

describe('анкета', () => {
  it('DRV-1: новый человек видит шесть документов «снять», просмотр анкету не создаёт', async () => {
    const who = people.next();
    const view = await me(who);
    expect(view).toMatchObject({ status: 'draft', closedBy: 'DRIVER_NOT_APPROVED', vehicle: null });
    expect(new Set(Object.values(statuses(view)))).toEqual(new Set(['missing']));
    expect(await prisma.driver.count({ where: { userId: who.id } })).toBe(0);
    await expect(open(who)).rejects.toMatchObject({ code: 'DRIVER_NOT_APPROVED' });
  });

  it('отправить можно, только когда есть все шесть и машина', async () => {
    const who = people.next();
    ok(await upload(who, 'passport'));
    const reply = await submit(who);
    expect(reply.status).toBe(400);
    expect(fields(reply)).toContainEqual({ path: 'documents.selfie', code: 'missing' });
    expect(fields(reply)).toContainEqual({ path: 'vehicle', code: 'missing' });
    expect(fields(reply)).not.toContainEqual({ path: 'documents.passport', code: 'missing' });
    expect((await me(who)).status).toBe('draft');
  });

  it('от первого снимка до одобрения', async () => {
    const who = await filled();
    expect(new Set(Object.values(statuses(await me(who))))).toEqual(new Set(['draft']));
    expect(ok(await submit(who)).status).toBe('pending');
    // ответ потерялся, нажал ещё раз
    expect(ok(await submit(who)).status).toBe('pending');
    // пока модератор смотрит, менять нельзя
    expect(code(await upload(who, 'selfie'))).toBe('FORBIDDEN');
    expect(code(await setCar(who))).toBe('FORBIDDEN');
    const view = await decide(who, { decision: 'approve' });
    expect(view).toMatchObject({ status: 'approved', closedBy: null });
    await expect(open(who)).resolves.toBeTruthy();
    const notices = await prisma.notification.findMany({ where: { userId: who.id } });
    expect(notices).toMatchObject([{ type: 'document_result', channel: 'push' }]);
    const [one] = await prisma.driverDocument.findMany({
      where: { driverId: await driverId(who) },
    });
    expect(one).toMatchObject({ reviewedBy: STAFF, reviewedAt: NOW });
  });

  it('машину указали после фото: документы относятся к ней', async () => {
    const who = people.next();
    for (const type of DOCUMENT_TYPES) ok(await upload(who, type));
    ok(await setCar(who));
    ok(await submit(who));
    const rows = await prisma.driverDocument.findMany({
      where: { driverId: await driverId(who), vehicleId: { not: null } },
    });
    expect(rows.map(({ type }) => type).sort()).toEqual(['vehicle_docs', 'vehicle_photo']);
  });

  it('номер: пробелы и русские буквы не важны, чужой номер занят, даже одновременно', async () => {
    const [a, b, c, d] = [people.next(), people.next(), people.next(), people.next()];
    expect(ok(await setCar(a, car('7777 ав-01'))).vehicle?.plate).toBe('7777AB01');
    expect(fields(await setCar(b, car('7777AB01')))).toContainEqual({
      path: 'plate',
      code: 'taken',
    });
    expect((await setCar(b, car('!!'))).status).toBe(400);
    const replies = await Promise.all([c, d].map((who) => setCar(who, car('8888AB01'))));
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 400]);
  });

  it('два запроса нового человека сразу: анкета одна', async () => {
    const who = people.next();
    const replies = await Promise.all([
      setCar(who),
      upload(who, 'selfie'),
      upload(who, 'passport'),
    ]);
    expect(replies.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(statuses(await me(who))).toMatchObject({ selfie: 'draft', passport: 'draft' });
  });
});

describe('решение модератора', () => {
  it('нужно новое фото: переснимает только его, остальное уже принято', async () => {
    const who = await filled();
    ok(await submit(who));
    const view = await decide(who, {
      decision: 'needs_photo',
      retake: [{ type: 'selfie', reason: 'Лицо не видно' }],
    });
    expect(view.status).toBe('needs_photo');
    expect(statuses(view)).toMatchObject({ selfie: 'needs_photo', passport: 'approved' });
    expect(view.documents.find(({ type }) => type === 'selfie')?.reason).toBe('Лицо не видно');
    expect(fields(await submit(who))).toEqual([
      'VALIDATION',
      { path: 'documents.selfie', code: 'needs_photo' },
    ]);
    ok(await upload(who, 'selfie'));
    ok(await submit(who));
    expect((await decide(who, { decision: 'approve' })).closedBy).toBeNull();
  });

  it('DOC-5: отказ, сам подать не может, диспетчер разрешил', async () => {
    const who = await filled();
    ok(await submit(who));
    const view = await decide(who, { decision: 'reject', reason: 'Чужие права' });
    expect(view).toMatchObject({ status: 'rejected', reason: 'Чужие права' });
    for (const reply of [await upload(who, 'selfie'), await setCar(who), await submit(who)])
      expect(code(reply)).toBe('FORBIDDEN');
    const id = await driverId(who);
    expect((await inTx((tx) => drivers().reopen(tx, id))).status).toBe('draft');
    // прежние снимки не приняты: нужны новые
    expect(fields(await submit(who))).toHaveLength(7);
    ok(await upload(who, 'selfie'));
  });

  it('водитель прислал другое, пока модератор смотрел: решение не принимаем', async () => {
    const who = await approved();
    ok(await upload(who, 'passport'));
    const old = await me(who);
    ok(await upload(who, 'passport'));
    await expect(decide(who, { decision: 'approve' }, old)).rejects.toMatchObject({
      code: 'DOCUMENTS_CHANGED',
    });
    await expect(
      decide(who, { decision: 'approve' }, { ...(await me(who)), vehicle: car('1AAA') }),
    ).rejects.toMatchObject({ code: 'DOCUMENTS_CHANGED' });
    await decide(who, { decision: 'approve' });
    // решать больше нечего: второй модератор нажал позже
    await expect(decide(who, { decision: 'approve' })).rejects.toMatchObject({
      code: 'DOCUMENTS_CHANGED',
    });
  });

  it('DOC-1: пока ждали ответа, срок вышел: одобрить нельзя', async () => {
    const who = await filled();
    ok(await submit(who));
    server.clock.set(new Date('2030-02-02T12:00:00+05:00'));
    await expect(decide(who, { decision: 'approve' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });
});

describe('сроки и замена', () => {
  it('A-14, DOC-1: в последний день действует, на следующий новые поездки закрыты', async () => {
    const who = await approved();
    server.clock.set(new Date('2030-02-01T23:59:00+05:00'));
    await expect(open(who)).resolves.toBeTruthy();
    server.clock.set(new Date('2030-02-02T00:00:00+05:00'));
    await expect(open(who)).rejects.toMatchObject({ code: 'DOCUMENT_EXPIRED' });
    const view = await me(who);
    expect(view).toMatchObject({ status: 'approved', closedBy: 'DOCUMENT_EXPIRED' });
    expect(statuses(view)).toMatchObject({ passport: 'expired', selfie: 'approved' });
  });

  it('DOC-2: новый документ на проверке, старый действует до своего срока', async () => {
    const who = await approved();
    const view = ok(await upload(who, 'taxi_license', '2035-01-01'));
    const licence = view.documents.find(({ type }) => type === 'taxi_license');
    expect(licence).toMatchObject({ status: 'pending', hasValid: true, expiresAt: '2035-01-01' });
    await expect(open(who)).resolves.toBeTruthy();
    // не приняли: работает по старому
    const after = await decide(who, {
      decision: 'needs_photo',
      retake: [{ type: 'taxi_license', reason: 'Размыто' }],
    });
    expect(after).toMatchObject({ status: 'approved', closedBy: null });
    server.clock.set(new Date('2030-02-02T12:00:00+05:00'));
    await expect(open(who)).rejects.toMatchObject({ code: 'DOCUMENT_EXPIRED' });
  });

  it('DOC-3: срок обязателен и не в прошлом', async () => {
    const who = people.next();
    const send1 = (extra: Record<string, string>) => send(who, 'POST', '/driver/documents', extra);
    expect(fields(await send1({ type: 'passport' }))).toContainEqual(
      expect.objectContaining({ path: 'expiresAt' }),
    );
    expect(fields(await upload(who, 'passport', '2030-01-09'))).toContainEqual({
      path: 'expiresAt',
      code: 'expired',
    });
    ok(await upload(who, 'passport', '2030-01-10'));
    ok(await send1({ type: 'vehicle_docs' }));
    expect((await send1({ type: 'другое' })).status).toBe(400);
  });

  it('DOC-4: сменил машину: закрыто до проверки, нужны новые бумаги на неё', async () => {
    const who = await approved();
    const old = await me(who);
    // то же самое: ничего не изменилось
    expect(ok(await setCar(who, old.vehicle ?? {})).closedBy).toBeNull();
    const view = ok(await setCar(who));
    expect(view).toMatchObject({ status: 'draft', closedBy: 'DRIVER_NOT_APPROVED' });
    expect(statuses(view)).toMatchObject({
      passport: 'approved',
      vehicle_docs: 'missing',
      vehicle_photo: 'missing',
    });
    ok(await upload(who, 'vehicle_docs'));
    ok(await upload(who, 'vehicle_photo'));
    ok(await submit(who));
    expect((await decide(who, { decision: 'approve' })).closedBy).toBeNull();
    // прежняя машина осталась для истории поездок
    const cars = await prisma.vehicle.findMany({ where: { driverId: await driverId(who) } });
    expect(cars.map(({ plate, isActive }) => [plate, isActive])).toEqual(
      expect.arrayContaining([
        [old.vehicle?.plate, false],
        [view.vehicle?.plate, true],
      ]),
    );
  });

  it('CANC-8: заблокированный не берёт новые, видно до какого дня', async () => {
    const who = await approved();
    const endsAt = new Date('2030-01-20T00:00:00Z');
    await prisma.driverBlock.create({
      data: { driverId: await driverId(who), reason: 'x', startsAt: NOW, endsAt },
    });
    await expect(open(who)).rejects.toMatchObject({
      code: 'DRIVER_BLOCKED',
      details: { until: endsAt.toISOString() },
    });
    server.clock.set(endsAt);
    await expect(open(who)).resolves.toBeTruthy();
  });

  it('водители из данных для разработки одобрены', async () => {
    const allowed = await prisma.driver.findUniqueOrThrow({ where: { id: seedId(8, 1) } });
    await expect(inTx((tx) => drivers().requireOpen(tx, allowed.userId))).resolves.toBeTruthy();
  });
});

describe('файлы', () => {
  const file = async (who: Person, path: string) => {
    const response = await server.fetch(`/v1${path}`, {
      headers: { Authorization: `Bearer ${who.access}` },
    });
    return { response, body: Buffer.from(await response.arrayBuffer()) };
  };

  it('на диске зашифровано, своё открывается, чужое нет', async () => {
    const [who, other] = [people.next(), people.next()];
    const view = ok(await upload(who, 'passport'));
    const documentId = view.documents[0]?.id ?? '';
    const path = `/driver/documents/${documentId}/file`;
    const { response, body } = await file(who, path);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect((await sharp(body).metadata()).width).toBe(300);

    const row = await prisma.driverDocument.findUniqueOrThrow({ where: { id: documentId } });
    const stored = await readFile(join(dir, row.fileKey));
    await expect(sharp(stored).metadata()).rejects.toThrow();
    expect(stored.includes(body.subarray(0, 32))).toBe(false);

    expect((await file(other, path)).response.status).toBe(404);
    expect((await server.fetch(`/v1${path}`)).status).toBe(401);
    // ключ файла и имя с телефона наружу не выходят
    expect(JSON.stringify(view)).not.toContain(row.fileKey);
    expect(server.logs.join('\n')).not.toContain('IMG_');
  });

  it('файл на диске изменили или подменили другим: не открывается', async () => {
    const storage = server.app.get(FileStorage);
    const [a, b] = [await storage.save(Buffer.from('один')), await storage.save(photo)];
    expect((await storage.read(a)).toString()).toBe('один');
    await writeFile(join(dir, a), await readFile(join(dir, b)));
    await expect(storage.read(a)).rejects.toThrow();
    for (const key of ['../../.env', 'dev/1/passport', randomUUID()])
      await expect(storage.read(key)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('место съёмки стёрто, большое уменьшено, поворот сохранён', async () => {
    const who = people.next();
    const big = await sharp(await picture(3000, 1000))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect(big.includes('Exif')).toBe(true);
    ok(await send(who, 'PUT', '/driver/qr', {}, big));
    const { body } = await file(who, '/driver/qr');
    const meta = await sharp(body).metadata();
    expect([meta.width, meta.height, meta.exif]).toEqual([667, 2000, undefined]);
    expect(body.includes('SecretPhone')).toBe(false);
  });

  it('не картинка, SVG, пусто и больше 10 МБ не принимаем, файлов не остаётся', async () => {
    const who = people.next();
    const before = (await readdir(dir)).length;
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    for (const bad of [Buffer.from('<?php'), svg, Buffer.alloc(0), null, photo.subarray(0, 200)]) {
      const reply = await send(who, 'POST', '/driver/documents', { type: 'selfie' }, bad);
      expect(reply.status).toBe(400);
      expect(fields(reply)).toContainEqual(expect.objectContaining({ path: 'file' }));
    }
    const huge = Buffer.concat([photo, Buffer.alloc(MAX_PHOTO_BYTES)]);
    const reply = await send(who, 'POST', '/driver/documents', { type: 'selfie' }, huge);
    expect([reply.status, code(reply)]).toEqual([413, 'VALIDATION']);
    expect(await readdir(dir)).toHaveLength(before);
  });

  it('переснял до проверки: прежний снимок удалён', async () => {
    const who = people.next();
    ok(await upload(who, 'selfie'));
    const before = (await readdir(dir)).length;
    ok(await upload(who, 'selfie'));
    expect(await readdir(dir)).toHaveLength(before);
    expect(await prisma.driverDocument.count({ where: { driverId: await driverId(who) } })).toBe(1);
  });

  it('повтор с тем же ключом: один документ и один файл', async () => {
    const [who, key] = [people.next(), randomUUID()];
    const first = ok(await upload(who, 'selfie', LATER, key));
    const before = (await readdir(dir)).length;
    expect(ok(await upload(who, 'selfie', LATER, key))).toEqual(first);
    expect(await readdir(dir)).toHaveLength(before);
    expect(
      (await file(who, `/driver/documents/${first.documents[4]?.id}/file`)).response.status,
    ).toBe(200);
  });

  it('PRICE-6: QR загрузил, заменил, удалил. Проверка не нужна', async () => {
    const who = await approved();
    expect(ok(await send(who, 'PUT', '/driver/qr', {})).hasQr).toBe(true);
    const before = (await readdir(dir)).length;
    expect(ok(await send(who, 'PUT', '/driver/qr', {}, await picture()))).toMatchObject({
      hasQr: true,
      closedBy: null,
    });
    expect(await readdir(dir)).toHaveLength(before);
    expect(ok(await call(server, who, 'DELETE', '/driver/qr')).hasQr).toBe(false);
    expect(await readdir(dir)).toHaveLength(before - 1);
    expect((await file(who, '/driver/qr')).response.status).toBe(404);
  });
});
