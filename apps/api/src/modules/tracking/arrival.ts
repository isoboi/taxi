import { decodeLine, leftOfLine, type Point, type Track } from '@taxi/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { MINUTE_MS } from '../trips/minutes.js';

export const trackInclude = {
  route: { select: { durationMin: true, polyline: true } },
  locations: { orderBy: { recordedAt: 'desc' }, take: 1 },
} satisfies Prisma.TripInclude;
type Row = Prisma.TripGetPayload<{ include: typeof trackInclude }>;

/** SAFE-4: место есть, только пока едут. */
export function positionOf({ status, locations: [last] }: Row): Track['position'] {
  if (status !== 'in_progress' || !last) return null;
  const { lat, lng, recordedAt } = last;
  return { lat, lng, at: recordedAt.toISOString() };
}

/** SAFE-5: время в пути по оставшейся части линии. Нет линии или точек: по времени выезда. */
export function arrivesAt(trip: Row, now: Date): Date | null {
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
