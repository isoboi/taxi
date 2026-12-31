import { getDebugNode } from '@angular/core';
import { adminTexts } from '@taxi/i18n/admin';
import type { AdminPlace, AdminRoute, StaffRole } from '@taxi/shared';
import { fakeServer, openAdmin, session, worker } from '../../testing/fake-server';
import { PointMap } from '../ui/point-map';

const t = adminTexts.catalog;
const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const khujand = { id: id(1), name: { ru: 'Худжанд', tg: 'Хуҷанд' }, isActive: true };
const dushanbe = { id: id(2), name: { ru: 'Душанбе', tg: 'Душанбе' }, isActive: true };
const end = ({ id, name }: typeof khujand) => ({ cityId: id, city: name });
const route: AdminRoute = {
  id: id(10),
  from: end(khujand),
  to: end(dushanbe),
  priceBack: 15000,
  priceFront: 17000,
  surcharge: 5000,
  distanceKm: 300,
  durationMin: 310,
  polyline: null,
  isActive: true,
};
const place: AdminPlace = {
  id: id(20),
  cityId: khujand.id,
  name: { ru: 'Автовокзал', tg: 'Истгоҳ' },
  lat: 40.2833,
  lng: 69.6333,
  arriveBeforeMin: 15,
  activeFrom: '2030-01-10T07:00:00.000Z',
  activeTo: null,
  isCurrent: true,
};
const old: AdminPlace = {
  ...place,
  id: id(21),
  name: { ru: 'Старый рынок', tg: 'Бозор' },
  activeFrom: '2029-01-10T07:00:00.000Z',
  activeTo: '2030-01-10T07:00:00.000Z',
  isCurrent: false,
};

const open = async (url: string, role: StaffRole = 'admin') => {
  const server = fakeServer({
    'GET /auth/me': session(worker(role)),
    'GET /cities': [khujand, dushanbe],
    'GET /routes': [route],
    'GET /meeting-places': [place, old],
    'GET /v1/config': { mapStyleUrl: null },
  });
  return { server, page: await openAdmin(server, url) };
};
const dialog = () => document.querySelector('mat-dialog-container') ?? document.body;
const cityRow = (name: string) =>
  [...document.querySelectorAll('tr')].find(
    (one) => one.querySelector('strong')?.textContent === name,
  );
const choose = async (
  page: Awaited<ReturnType<typeof openAdmin>>,
  select: string,
  option: string,
) => {
  dialog().querySelector<HTMLElement>(`mat-select[name="${select}"]`)?.click();
  await page.settle();
  [...document.querySelectorAll<HTMLElement>('mat-option')]
    .find((one) => one.textContent.trim() === option)
    ?.click();
  await page.settle();
};

it('диспетчер и модератор смотрят, но ничего не меняют', async () => {
  const { page } = await open('/catalog/routes', 'dispatcher');
  expect(page.row('Худжанд → Душанбе').textContent).toContain('5 ч 10 мин');
  for (const name of [t.addRoute, t.addCity, t.edit, t.off]) expect(page.has(name)).toBe(false);
  await page.go('/catalog/prices');
  expect(page.has(t.edit)).toBe(false);
  await page.go('/catalog/places');
  expect(page.text()).toContain('Автовокзал');
  for (const name of [t.newPlace, t.rename]) expect(page.has(name)).toBe(false);
});

it('PRICE-2: цена в сомони уходит дирамами, «Вся машина» считается сама', async () => {
  const { server, page } = await open('/catalog/prices');
  expect(page.text()).toContain(t.pricesText);
  const row = page.row('Худжанд → Душанбе');
  // 170 + 3 × 150
  expect([...row.querySelectorAll('td')].map((one) => one.textContent.trim())).toEqual(
    expect.arrayContaining(['150', '170', '50', '620']),
  );
  await page.click(t.edit, row);
  await page.type('back', '160,5');
  expect(dialog().textContent).toContain('651,50 сомони');
  for (const wrong of ['', '160,555', 'сто', '0']) {
    await page.type('back', wrong);
    expect(page.button(adminTexts.save).disabled).toBe(true);
  }
  await page.type('back', '160,5');
  server.answers[`PATCH /routes/${route.id}`] = { ...route, priceBack: 16050 };
  server.answers['GET /routes'] = [{ ...route, priceBack: 16050 }];
  await page.click(adminTexts.save);
  expect(server.sent.at(-2)?.body).toEqual({
    priceBack: 16050,
    priceFront: 17000,
    surcharge: 5000,
  });
  expect(page.row('Худжанд → Душанбе').textContent).toContain('160,50');
});

it('новый маршрут: занятая пара остаётся в окне, повтор после обрыва с тем же ключом', async () => {
  const { server, page } = await open('/catalog/routes');
  await page.click(t.addRoute);
  await choose(page, 'from', 'Душанбе');
  await choose(page, 'to', 'Худжанд');
  for (const [name, value] of Object.entries({
    distance: '300',
    duration: '310',
    back: '150',
    front: '170',
  }))
    await page.type(name, value);
  // доплату не заполнили
  expect(page.button(adminTexts.save).disabled).toBe(true);
  await page.type('surcharge', '0');

  server.answers['POST /routes'] = {
    code: 'VALIDATION',
    details: { fields: [{ path: 'toCityId', code: 'taken' }] },
  };
  await page.click(adminTexts.save);
  expect(dialog().textContent).toContain(t.routeTaken);
  server.answers['POST /routes'] = 'DOWN';
  await page.click(adminTexts.save);
  server.answers['POST /routes'] = route;
  await page.click(adminTexts.save);
  const sent = server.sent.filter(({ method }) => method === 'POST');
  expect(sent.at(-1)?.body).toEqual({
    fromCityId: dushanbe.id,
    toCityId: khujand.id,
    distanceKm: 300,
    durationMin: 310,
    polyline: null,
    priceBack: 15000,
    priceFront: 17000,
    surcharge: 0,
  });
  expect(sent.at(-1)?.key).toBeTruthy();
  expect(sent.at(-1)?.key).toBe(sent.at(-2)?.key);
  expect(document.querySelector('mat-dialog-container')).toBeNull();
});

it('MEET-4: выключить маршрут и город можно только с причиной', async () => {
  const { server, page } = await open('/catalog/routes');
  await page.click(t.off, page.row('Худжанд → Душанбе'));
  expect(page.button(t.off, dialog()).disabled).toBe(true);
  await page.type('reason', 'Дорога закрыта');
  server.answers[`PATCH /routes/${route.id}`] = { ...route, isActive: false };
  await page.click(t.off, dialog());
  expect(server.sent.find(({ method }) => method === 'PATCH')?.body).toEqual({
    isActive: false,
    reason: 'Дорога закрыта',
  });

  // маршрут включён, но город нет: людям он не виден, и таблица говорит почему
  server.answers['GET /cities'] = [khujand, { ...dushanbe, isActive: false }];
  await page.click(t.off, cityRow('Душанбе'));
  await page.type('reason', 'Проверка');
  server.answers[`PATCH /cities/${dushanbe.id}`] = { ...dushanbe, isActive: false };
  await page.click(t.off, dialog());
  expect(page.row('Худжанд → Душанбе').textContent).toContain(t.states.cityOff);
});

it('линию дороги меняют отдельно от цен', async () => {
  const { server, page } = await open('/catalog/routes');
  await page.click(t.edit, page.row('Худжанд → Душанбе'));
  expect(dialog().querySelector('[name="back"]')).toBeNull();
  await page.type('line', 'не линия');
  expect(page.button(adminTexts.save).disabled).toBe(true);
  await page.type('line', ' _p~iF~ps|U ');
  server.answers[`PATCH /routes/${route.id}`] = route;
  await page.click(adminTexts.save);
  expect(server.sent.find(({ method }) => method === 'PATCH')?.body).toEqual({
    distanceKm: 300,
    durationMin: 310,
    polyline: '_p~iF~ps|U',
  });
});

it('MEET-2: новое место без карты: координаты числами', async () => {
  const { server, page } = await open('/catalog/places');
  expect(page.text()).toContain(adminTexts.map.unavailable);
  expect(page.row('Старый рынок').textContent).toContain('10.01.2030');
  await page.click(t.newPlace);
  // время прихода берём от прежнего места
  await page.type('ru', 'Новый вокзал');
  await page.type('tg', 'Истгоҳи нав');
  await page.type('lat', '40.3');
  expect(page.button(adminTexts.save).disabled).toBe(true);
  await page.type('lng', '690');
  expect(page.button(adminTexts.save).disabled).toBe(true);
  await page.type('lng', '69.65');
  server.answers['POST /meeting-places'] = { ...place, id: id(22) };
  await page.click(adminTexts.save);
  const sent = server.sent.find(({ method }) => method === 'POST');
  expect(sent?.body).toEqual({
    cityId: khujand.id,
    name: { ru: 'Новый вокзал', tg: 'Истгоҳи нав' },
    lat: 40.3,
    lng: 69.65,
    arriveBeforeMin: 15,
  });
  expect(page.text()).toContain(t.placeSaved);
});

it('нажали на карту: координаты встали в поля', async () => {
  const { page } = await open('/catalog/places');
  await page.click(t.newPlace);
  const probe = getDebugNode(dialog().querySelector('app-point-map'));
  (probe?.componentInstance as PointMap).pick.emit({ lat: 40.111111, lng: 69.222222 });
  await page.settle();
  const value = (name: string) =>
    document.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value;
  expect([value('lat'), value('lng')]).toEqual(['40.111111', '69.222222']);
});

it('MEET-3: у действующего места правят только название', async () => {
  const { server, page } = await open('/catalog/places');
  await page.click(t.rename);
  expect(dialog().querySelector('[name="lat"]')).toBeNull();
  await page.type('ru', ' Вокзал ');
  server.answers[`PATCH /meeting-places/${place.id}`] = place;
  await page.click(adminTexts.save);
  expect(server.sent.find(({ method }) => method === 'PATCH')?.body).toEqual({
    name: { ru: 'Вокзал', tg: 'Истгоҳ' },
  });
});

it('город выбирают из адреса, без места понятно, чем это грозит', async () => {
  const { page } = await open(`/catalog/places?city=${dushanbe.id}`);
  expect(page.text()).toContain(t.noPlace);
  expect(page.text()).not.toContain('Старый рынок');
});
