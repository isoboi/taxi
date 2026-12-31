import { Injectable } from '@nestjs/common';
import {
  type AdminTrip,
  type AdminTripCard,
  type AdminTripsPage,
  type AdminTripsQuery,
  plateSchema,
  type SeatNo,
} from '@taxi/shared';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { SettingsService } from '../settings/settings.service.js';
import { DriverTripsService } from './driver-trips.service.js';
import { priceOf } from './driver-trip-view.js';
import { dayOf } from './minutes.js';
import { assignTime, isBeforeStart, isReleasable } from './staff-terms.js';

type Tx = Prisma.TransactionClient;

const cardInclude = {
  route: { include: { fromCity: true, toCity: true } },
  fromPlace: true,
  toPlace: true,
  driver: { include: { user: true } },
  vehicle: true,
  seats: { orderBy: { seatNo: 'asc' } },
} satisfies Prisma.TripInclude;
type CardRow = Prisma.TripGetPayload<{ include: typeof cardInclude }>;

const tripInclude = {
  ...cardInclude,
  requests: { orderBy: { id: 'asc' }, include: { user: true, noShows: true } },
  events: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.TripInclude;

const dataSchema = z.object({
  requestId: z.uuid().nullable().catch(null),
  driverId: z.uuid().nullable().catch(null),
  reason: z.string().nullable().catch(null),
});
const iso = (at: Date | null) => at?.toISOString() ?? null;

/** «Поездки и заявки» в админке: только чтение. */
@Injectable()
export class StaffTripViewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly driverTrips: DriverTripsService,
  ) {}

  /** Поздние дни сверху. */
  async list(query: AdminTripsQuery): Promise<AdminTripsPage> {
    const { search, date, routeId, status, cursor, limit } = query;
    const rows = await this.prisma.trip.findMany({
      where: {
        ...(date && { serviceDate: new Date(date) }),
        ...(routeId && { routeId }),
        ...(status && { status }),
        ...(search && { OR: matches(search) }),
      },
      include: cardInclude,
      orderBy: [{ serviceDate: 'desc' }, { windowStart: 'desc' }, { id: 'desc' }],
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map(toCard);
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  async one(id: string, tx: Tx = this.prisma): Promise<AdminTrip> {
    const trip = await tx.trip.findUnique({ where: { id }, include: tripInclude });
    if (!trip) throw new AppError('NOT_FOUND');
    const { status, surcharge, requests } = trip;
    const requestIds = requests.map((one) => one.id);
    // человек перешёл из другой машины: вопросы о ней здесь не показываем
    const ofTrip = { OR: [{ tripId: id }, { tripId: null, requestId: { in: requestIds } }] };
    const questions = await tx.question.findMany({ where: ofTrip, orderBy: { id: 'asc' } });
    const plannedAt = assignTime(
      await this.driverTrips.load(tx, id),
      this.clock.now(),
      await this.settings.load(tx),
    );
    const actorOf = await this.actors(tx, [
      ...trip.events.map(({ actor }) => actor),
      ...questions.flatMap(({ answeredByStaffId: by }) => (by ? [`staff:${by}`] : [])),
    ]);
    const events = trip.events.map((event) => ({ ...event, data: dataSchema.parse(event.data) }));
    const drivers = await tx.driver.findMany({
      where: { id: { in: events.flatMap(({ data }) => data.driverId ?? []) } },
      select: { id: true, user: { select: { name: true } } },
    });
    return {
      ...toCard(trip),
      plannedAt: iso(plannedAt),
      isDriverCar: trip.isDriverCar,
      ownSeats: trip.seats
        .filter((seat) => seat.status === 'own')
        .map(({ seatNo }) => seatNo as SeatNo),
      surcharge,
      canAssign: plannedAt !== null,
      canCancel: isBeforeStart(status),
      riders: requests.map((request) => {
        const seats = trip.seats.filter(({ requestId }) => requestId === request.id);
        const { user, isForOther } = request;
        return {
          requestId: request.id,
          status: request.status,
          name: request.riderName,
          phone: request.riderPhone,
          bookedBy: isForOther && user ? { name: user.name, phone: user.phone } : null,
          hasAccount: user !== null,
          seats: seats.map(({ seatNo }) => seatNo as SeatNo),
          price: priceOf(seats) + surcharge * seats.length,
          window: {
            start: request.windowStart.toISOString(),
            end: request.windowEnd.toISOString(),
          },
          confirmedAt: iso(request.confirmedAt),
          cancelledAt: iso(request.cancelledAt),
          noShows: request.noShows
            .filter(({ tripId }) => tripId === id)
            .map(({ id: noShowId, isLateCancel, removedAt, removeReason }) => ({
              id: noShowId,
              isLateCancel,
              removedAt: iso(removedAt),
              removeReason,
            })),
          canRelease: isReleasable(request.status, status),
        };
      }),
      events: events.map(({ id: eventId, type, createdAt, actor, data }) => ({
        id: eventId,
        type,
        at: createdAt.toISOString(),
        actor: actorOf(actor),
        requestId: data.requestId,
        driverName: drivers.find((one) => one.id === data.driverId)?.user.name ?? null,
        reason: data.reason,
      })),
      questions: questions.map((one) => ({
        id: one.id,
        type: one.type,
        status: one.status,
        requestId: one.requestId,
        answer: one.answer,
        askedAt: one.askedAt.toISOString(),
        answeredAt: iso(one.answeredAt),
        answeredBy: one.answeredByStaffId ? actorOf(`staff:${one.answeredByStaffId}`).name : null,
      })),
      notifications: await this.notifications(tx, trip, requestIds),
    };
  }

  /** Имена тех, кто менял поездку. */
  private async actors(tx: Tx, actors: string[]) {
    const idsOf = (kind: string) =>
      actors.flatMap((one) => (one.startsWith(`${kind}:`) ? [one.slice(kind.length + 1)] : []));
    const [users, staff] = [
      await tx.user.findMany({
        where: { id: { in: idsOf('user') } },
        select: { id: true, name: true, driver: { select: { id: true } } },
      }),
      await tx.staff.findMany({
        where: { id: { in: idsOf('staff') } },
        select: { id: true, name: true },
      }),
    ];
    return (actor: string): AdminTrip['events'][number]['actor'] => {
      const [kind, id] = actor.split(':');
      if (kind === 'staff') return { kind, name: staff.find((one) => one.id === id)?.name ?? null };
      const user = users.find((one) => one.id === id);
      if (kind !== 'user') return { kind: 'system', name: null };
      return { kind: user?.driver ? 'driver' : 'passenger', name: user?.name ?? null };
    };
  }

  private async notifications(
    tx: Tx,
    { id, createdAt }: CardRow,
    requestIds: string[],
  ): Promise<AdminTrip['notifications']> {
    const has = (key: string, value: string) => ({ params: { path: [key], equals: value } });
    const rows = await tx.notification.findMany({
      where: {
        // по дате есть индекс, а по params нет
        createdAt: { gte: createdAt },
        OR: [has('tripId', id), ...requestIds.map((one) => has('requestId', one))],
      },
      include: { user: { select: { name: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows
      .filter(({ params }) => {
        // человек перешёл из другой машины: о ней здесь не показываем
        const { tripId } = z.object({ tripId: z.string().optional() }).parse(params);
        return tripId === undefined || tripId === id;
      })
      .map((one) => ({
        id: one.id,
        type: one.type,
        channel: one.channel,
        status: one.status,
        to: one.user?.name ?? one.phone,
        createdAt: one.createdAt.toISOString(),
        sentAt: iso(one.sentAt),
      }));
  }
}

function matches(search: string): Prisma.TripWhereInput[] {
  const digits = search.replace(/\D/g, '');
  const plate = plateSchema.safeParse(search);
  const phone = { contains: digits };
  return [
    // по двум цифрам нашлись бы почти все
    ...(digits.length >= 3
      ? [
          { requests: { some: { OR: [{ riderPhone: phone }, { user: { phone } }] } } },
          { driver: { user: { phone } } },
        ]
      : []),
    ...(plate.success ? [{ vehicle: { plate: { contains: plate.data } } }] : []),
    // ни телефона, ни номера: не показываем все поездки подряд
    { id: { in: [] } },
  ];
}

function toCard(trip: CardRow): AdminTripCard {
  const { id, status, route, driver, departsAt, seats } = trip;
  return {
    id,
    status,
    from: toRouteEnd(route.fromCity, trip.fromPlace),
    to: toRouteEnd(route.toCity, trip.toPlace),
    date: dayOf(trip),
    departsAt: iso(departsAt),
    window: { start: trip.windowStart.toISOString(), end: trip.windowEnd.toISOString() },
    people: seats.filter((seat) => seat.status === 'taken' || seat.status === 'own').length,
    driver: driver && { id: driver.id, name: driver.user.name, phone: driver.user.phone },
    plate: trip.vehicle?.plate ?? null,
  };
}
