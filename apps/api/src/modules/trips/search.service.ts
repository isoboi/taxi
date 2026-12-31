import { Injectable } from '@nestjs/common';
import {
  intersect,
  type NowResult,
  type SearchQuery,
  type SearchResult,
  serviceDay,
  type Settings,
  type TripCard,
  type Window,
} from '@taxi/shared';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { SettingsService } from '../settings/settings.service.js';
import { requireBookable, toDate, wantedTime } from './minutes.js';
import {
  isFree,
  isHeldBy,
  openWindow,
  toDriverCard,
  toSeats,
  tripInclude,
  type TripRow,
  type Viewer,
} from './trip-view.js';

interface Found {
  trip: TripRow;
  open: Window;
}

/** Только читает: какие машины и группы показать пассажиру. */
@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
  ) {}

  /** TIME-8, TIME-15: машины с водителем до конца сегодняшнего дня, ближайшие сверху. */
  async now(userId: string, routeId: string, seats: number): Promise<NowResult> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    const found = await this.find(this.prisma, {
      where: { routeId, serviceDate: new Date(serviceDay(now)), driverId: { not: null } },
      who: userId,
      seats,
      now,
      settings,
    });
    found.sort((a, b) => a.open.start - b.open.start);
    return {
      now: now.toISOString(),
      items: found.flatMap(({ trip, open }) => {
        const { id, departsAt, driver, seats } = toCard(trip, open, userId, now, settings);
        return departsAt && driver ? [{ id, departsAt, driver, seats }] : [];
      }),
    };
  }

  async search(userId: string, query: SearchQuery): Promise<SearchResult> {
    const { now, ...found } = await this.onTime(userId, query);
    return { now: now.toISOString(), items: query.outside ? found.later : found.fits };
  }

  /** Машины на выбранное время и отдельно те, что позже (TIME-16). */
  async onTime(
    who: Viewer,
    query: Pick<SearchQuery, 'routeId' | 'date' | 'time' | 'shift' | 'seats'>,
  ): Promise<{ now: Date; fits: TripCard[]; later: TripCard[] }> {
    const { routeId, date, seats } = query;
    const now = this.clock.now();
    const settings = await this.settings.load();
    requireBookable(date, now, settings);
    const { wantedAt, window } = wantedTime(date, query, 'time', settings);
    const found = await this.find(this.prisma, {
      where: { routeId, serviceDate: new Date(date) },
      who,
      seats,
      now,
      settings,
    });

    const wanted = { start: wantedAt, end: wantedAt };
    const fits = found
      .flatMap(({ trip, open }) => {
        const common = intersect(open, window);
        return common ? [{ trip, open: common }] : [];
      })
      .sort(
        (a, b) =>
          // сначала машины с водителем, потом группы, где больше людей
          Number(b.trip.driverId !== null) - Number(a.trip.driverId !== null) ||
          (a.trip.driverId ? 0 : peopleIn(b.trip) - peopleIn(a.trip)) ||
          gap(a.open, wanted) - gap(b.open, wanted),
      );
    // TIME-16: ближайшие к выбранному времени
    const later = found
      .filter(({ open }) => open.start > window.end)
      .sort((a, b) => a.open.start - b.open.start);
    const toCards = (rows: Found[]) =>
      rows.map(({ trip, open }) => toCard(trip, open, who, now, settings));
    return { now, fits: toCards(fits), later: toCards(later) };
  }

  /** SEAT-17: другие машины того же дня, если в этой мест больше нет. */
  async alternatives(
    tx: Prisma.TransactionClient,
    full: TripRow,
    who: Viewer,
    seats: number,
  ): Promise<TripCard[]> {
    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const { routeId, serviceDate, id } = full;
    const found = await this.find(tx, {
      where: { routeId, serviceDate, id: { not: id } },
      who,
      seats,
      now,
      settings,
    });
    const target = openWindow(full, now, settings);
    if (target) found.sort((a, b) => gap(a.open, target) - gap(b.open, target));
    return found
      .slice(0, settings.alternatives_max)
      .map(({ trip, open }) => toCard(trip, open, who, now, settings));
  }

  private async find(
    tx: Prisma.TransactionClient,
    query: {
      where: Prisma.TripWhereInput;
      who: Viewer;
      seats: number;
      now: Date;
      settings: Settings;
    },
  ): Promise<Found[]> {
    const { where, who, seats, now, settings } = query;
    const trips = await tx.trip.findMany({
      where: {
        ...where,
        status: { in: ['gathering', 'assigned', 'confirmed'] },
        // SHORT-5: договорились ехать втроём
        surcharge: 0,
        OR: [{ departsAt: null }, { departsAt: { gt: now } }],
      },
      include: tripInclude,
      orderBy: { id: 'asc' },
    });
    return trips.flatMap((trip) => {
      const open = openWindow(trip, now, settings);
      // своё удержанное место для человека тоже свободно
      const free = trip.seats.filter((seat) => isFree(seat, now) || isHeldBy(seat, who, now));
      // водитель не пассажир в своей машине
      const isOwnCar = trip.driver?.userId === who;
      return open && free.length >= seats && !isOwnCar ? [{ trip, open }] : [];
    });
  }
}

const peopleIn = ({ seats }: TripRow) =>
  seats.filter(({ status }) => status === 'taken' || status === 'own').length;

/** Сколько минут между двумя промежутками. 0: пересекаются. */
const gap = (a: Window, b: Window) => Math.max(0, a.start - b.end, b.start - a.end);

function toCard(trip: TripRow, open: Window, who: Viewer, now: Date, settings: Settings): TripCard {
  return {
    id: trip.id,
    window: { start: toDate(open.start).toISOString(), end: toDate(open.end).toISOString() },
    departsAt: trip.departsAt?.toISOString() ?? null,
    seats: toSeats(trip, who, now).map(({ seatNo, status, price }) => ({
      seatNo,
      status,
      price,
    })),
    people: peopleIn(trip),
    driver: toDriverCard(trip, settings),
  };
}
