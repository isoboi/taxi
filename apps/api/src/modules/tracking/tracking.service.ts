import { Injectable } from '@nestjs/common';
import { decodeLine, leftOfLine, type Locations, type Point, type Track } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { RequestStatus } from '../../generated/prisma/enums.js';
import { MINUTE_MS } from '../trips/minutes.js';

type Tx = Prisma.TransactionClient;

/** Кто едет в этой машине. Не пришёл или отменил: следить за ней уже незачем. */
const RIDING = ['driver_found', 'confirmed', 'onboard', 'completed'] satisfies RequestStatus[];

const include = {
  route: { select: { durationMin: true, polyline: true } },
  locations: { orderBy: { recordedAt: 'desc' }, take: 1 },
} satisfies Prisma.TripInclude;
type Row = Prisma.TripGetPayload<{ include: typeof include }>;

/** Где машина и когда приедет: SAFE-2, SAFE-4. */
@Injectable()
export class TrackingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  /** SAFE-4: остаётся только то, что снято между «Едем» и «Завершить». */
  async save(tx: Tx, userId: string, tripId: string, { points }: Locations): Promise<void> {
    const trip = await tx.trip.findFirst({ where: { id: tripId, driver: { userId } } });
    if (!trip) throw new AppError('NOT_FOUND');
    const { status, startedAt, completedAt } = trip;
    if (status === 'cancelled') throw new AppError('TRIP_CLOSED');
    // «Едем» ещё не дошло: телефон пришлёт точки снова после него
    if (status !== 'in_progress' && status !== 'completed') throw new AppError('TRIP_CHANGED');
    if (!startedAt) return;
    const now = this.clock.now();
    const kept = points
      // BOARD-9: будущего времени не бывает
      .map(({ lat, lng, at }) => ({ lat, lng, at: new Date(at) > now ? now : new Date(at) }))
      .filter(({ at }) => at >= startedAt && (!completedAt || at <= completedAt));
    await tx.tripLocation.createMany({
      data: kept.map(({ lat, lng, at }) => ({ tripId, lat, lng, recordedAt: at })),
      skipDuplicates: true,
    });
  }

  /** Чужая поездка не отличается от несуществующей. */
  async track(userId: string, tripId: string, withLine: boolean): Promise<Track> {
    const trip = await this.prisma.trip.findFirst({
      where: { id: tripId, requests: { some: { userId, status: { in: RIDING } } } },
      include,
    });
    if (!trip) throw new AppError('NOT_FOUND');
    const now = this.clock.now();
    return {
      status: trip.status,
      position: positionOf(trip),
      arrivesAt: arrivesAt(trip, now)?.toISOString() ?? null,
      polyline: withLine ? trip.route.polyline : null,
      now: now.toISOString(),
    };
  }
}

function positionOf({ status, locations: [last] }: Row): Track['position'] {
  if (status !== 'in_progress' || !last) return null;
  const { lat, lng, recordedAt } = last;
  return { lat, lng, at: recordedAt.toISOString() };
}

/** Время в пути по оставшейся части линии. Нет линии или точек: по времени выезда. */
function arrivesAt(trip: Row, now: Date): Date | null {
  const { status, startedAt, departsAt, route, locations } = trip;
  if (status === 'completed' || status === 'cancelled') return null;
  const [last] = status === 'in_progress' ? locations : [];
  const left = last && leftOnRoad(route.polyline, last);
  const from = typeof left === 'number' ? last?.recordedAt : (startedAt ?? departsAt);
  if (!from) return null;
  const at = from.getTime() + (left ?? 1) * route.durationMin * MINUTE_MS;
  // опаздывают: «приедем час назад» не показываем
  return new Date(status === 'in_progress' ? Math.max(at, now.getTime()) : at);
}

const leftOnRoad = (line: string | null, point: Point) =>
  line ? leftOfLine(decodeLine(line), point) : null;
