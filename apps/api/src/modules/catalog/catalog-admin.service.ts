import { Injectable } from '@nestjs/common';
import type {
  AdminCity,
  AdminPlace,
  AdminRoute,
  CreateCity,
  CreatePlace,
  CreateRoute,
  UpdateCity,
  UpdatePlace,
  UpdateRoute,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { City, MeetingPlace, Prisma, Route } from '../../generated/prisma/client.js';
import { currentPlace } from './current-place.js';

type Tx = Prisma.TransactionClient;
/** Что было и что стало: и для ответа, и для журнала. */
export interface Changed<View> {
  before: View;
  after: View;
}

const cities = { include: { fromCity: true, toCity: true } } as const;

/** Города, маршруты, цены и места встречи: правит главный администратор. */
@Injectable()
export class CatalogAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  async cities(): Promise<AdminCity[]> {
    const all = await this.prisma.city.findMany({ orderBy: { id: 'asc' } });
    return all.map(toCity);
  }

  async createCity(tx: Tx, { name }: CreateCity): Promise<AdminCity> {
    return toCity(await tx.city.create({ data: { nameRu: name.ru, nameTg: name.tg } }));
  }

  /** MEET-4 */
  async updateCity(tx: Tx, id: string, input: UpdateCity): Promise<Changed<AdminCity>> {
    const old = await lockCity(tx, id);
    const city = await tx.city.update({
      where: { id },
      data: {
        nameRu: input.name?.ru ?? old.nameRu,
        nameTg: input.name?.tg ?? old.nameTg,
        isActive: input.isActive ?? old.isActive,
      },
    });
    return { before: toCity(old), after: toCity(city) };
  }

  async routes(): Promise<AdminRoute[]> {
    const all = await this.prisma.route.findMany({ ...cities, orderBy: { id: 'asc' } });
    return all.map(toRoute);
  }

  async createRoute(tx: Tx, input: CreateRoute): Promise<AdminRoute> {
    const { fromCityId, toCityId } = input;
    const known = await tx.city.count({ where: { id: { in: [fromCityId, toCityId] } } });
    if (known < 2) throw new AppError('NOT_FOUND');
    const [created] = await tx.route.createManyAndReturn({ data: [input], skipDuplicates: true });
    if (!created)
      throw new AppError('VALIDATION', { fields: [{ path: 'toCityId', code: 'taken' }] });
    return toRoute(await tx.route.findUniqueOrThrow({ ...cities, where: { id: created.id } }));
  }

  /** PRICE-2: прежние заявки помнят свою цену сами, здесь меняется только будущее. */
  async updateRoute(tx: Tx, id: string, input: UpdateRoute): Promise<Changed<AdminRoute>> {
    await tx.$queryRaw`SELECT id FROM "Route" WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const old = await tx.route.findUnique({ ...cities, where: { id } });
    if (!old) throw new AppError('NOT_FOUND');
    const { polyline } = input;
    const route = await tx.route.update({
      ...cities,
      where: { id },
      data: {
        priceBack: input.priceBack ?? old.priceBack,
        priceFront: input.priceFront ?? old.priceFront,
        surcharge: input.surcharge ?? old.surcharge,
        distanceKm: input.distanceKm ?? old.distanceKm,
        durationMin: input.durationMin ?? old.durationMin,
        polyline: polyline === undefined ? old.polyline : polyline,
        isActive: input.isActive ?? old.isActive,
      },
    });
    return { before: toRoute(old), after: toRoute(route) };
  }

  /** Новые сверху: действующее место города стоит раньше прежних. */
  async places(): Promise<AdminPlace[]> {
    const current = await this.prisma.city.findMany({
      select: { places: currentPlace(this.clock.now()) },
    });
    const ids = new Set(current.flatMap(({ places }) => places.map(({ id }) => id)));
    const all = await this.prisma.meetingPlace.findMany({
      orderBy: [{ cityId: 'asc' }, { activeFrom: 'desc' }, { id: 'desc' }],
    });
    return all.map((place) => toPlace(place, ids.has(place.id)));
  }

  /**
   * MEET-1: город блокируем, иначе два администратора сразу оставили бы два места.
   * MEET-2: поездка хранит номер своего места, поэтому собранные группы не заметят.
   */
  async createPlace(
    tx: Tx,
    input: CreatePlace,
  ): Promise<{ old: string | null; place: AdminPlace }> {
    const { cityId, name, ...point } = input;
    await lockCity(tx, cityId);
    const now = this.clock.now();
    const old = await currentIn(tx, cityId, now);
    await tx.meetingPlace.updateMany({
      where: { cityId, OR: [{ activeTo: null }, { activeTo: { gt: now } }] },
      data: { activeTo: now },
    });
    const place = await tx.meetingPlace.create({
      data: { ...point, cityId, nameRu: name.ru, nameTg: name.tg, activeFrom: now },
    });
    return { old: old?.id ?? null, place: toPlace(place, true) };
  }

  /** MEET-3 */
  async renamePlace(tx: Tx, id: string, { name }: UpdatePlace): Promise<Changed<AdminPlace>> {
    const found = await tx.meetingPlace.findUnique({ where: { id } });
    if (!found) throw new AppError('NOT_FOUND');
    await lockCity(tx, found.cityId);
    const old = await tx.meetingPlace.findUniqueOrThrow({ where: { id } });
    const place = await tx.meetingPlace.update({
      where: { id },
      data: { nameRu: name.ru, nameTg: name.tg },
    });
    const current = await currentIn(tx, old.cityId, this.clock.now());
    const isCurrent = current?.id === id;
    return { before: toPlace(old, isCurrent), after: toPlace(place, isCurrent) };
  }
}

/** NO KEY: новые маршруты и места со ссылкой на город не ждут. */
async function lockCity(tx: Tx, id: string): Promise<City> {
  await tx.$queryRaw`SELECT id FROM "City" WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
  const city = await tx.city.findUnique({ where: { id } });
  if (!city) throw new AppError('NOT_FOUND');
  return city;
}

async function currentIn(tx: Tx, cityId: string, now: Date): Promise<MeetingPlace | undefined> {
  const { where, ...rest } = currentPlace(now);
  const [place] = await tx.meetingPlace.findMany({ ...rest, where: { ...where, cityId } });
  return place;
}

const toCity = ({ id, nameRu, nameTg, isActive }: City): AdminCity => ({
  id,
  name: { ru: nameRu, tg: nameTg },
  isActive,
});

const toEnd = (city: City) => ({ cityId: city.id, city: { ru: city.nameRu, tg: city.nameTg } });

const toRoute = (route: Route & { fromCity: City; toCity: City }): AdminRoute => ({
  id: route.id,
  from: toEnd(route.fromCity),
  to: toEnd(route.toCity),
  priceBack: route.priceBack,
  priceFront: route.priceFront,
  surcharge: route.surcharge,
  distanceKm: route.distanceKm,
  durationMin: route.durationMin,
  polyline: route.polyline,
  isActive: route.isActive,
});

const toPlace = (place: MeetingPlace, isCurrent: boolean): AdminPlace => ({
  id: place.id,
  cityId: place.cityId,
  name: { ru: place.nameRu, tg: place.nameTg },
  lat: place.lat,
  lng: place.lng,
  arriveBeforeMin: place.arriveBeforeMin,
  activeFrom: place.activeFrom.toISOString(),
  activeTo: place.activeTo?.toISOString() ?? null,
  isCurrent,
});
