import type { Prisma } from '../../generated/prisma/client.js';

type Tx = Prisma.TransactionClient;

/** docs/04-database.md, раздел 6. Номер это место в порядке блокировок. */
const RANK = { day: 1, user: 2, driver: 3, trip: 4, seats: 5 } as const;
type Kind = keyof typeof RANK;
interface Lock {
  kind: Kind;
  key: string;
}

const held = new WeakMap<Tx, Lock[]>();

export const isLocked = (tx: Tx, kind: Kind, key: string) =>
  held.get(tx)?.some((lock) => lock.kind === kind && lock.key === key) ?? false;

/**
 * Две транзакции с разным порядком блокировок ждали бы друг друга вечно. В тестах это
 * случается редко, поэтому неверный порядок запрещаем сразу, даже без второй транзакции.
 */
async function acquire(tx: Tx, kind: Kind, key: string, lock: () => Promise<unknown>) {
  if (isLocked(tx, kind, key)) return;
  const locks = held.get(tx) ?? [];
  const late = locks.find(
    (other) => RANK[other.kind] > RANK[kind] || (other.kind === kind && other.key > key),
  );
  if (late) throw new Error(`Порядок блокировок: ${kind} ${key} после ${late.kind} ${late.key}`);
  await lock();
  held.set(tx, [...locks, { kind, key }]);
}

/** Маршрут и день: только когда меняется состав поездок. */
export function lockDay(tx: Tx, routeId: string, day: string): Promise<void> {
  const key = `${routeId}:${day}`;
  return acquire(
    tx,
    'day',
    key,
    // ::text: ответ void драйвер Prisma прочитать не умеет
    () => tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`,
  );
}

/**
 * Всё, что один человек занимает в разных машинах. NO KEY: чужие записи со ссылкой
 * на этого человека не ждут.
 */
export function lockUser(tx: Tx, userId: string): Promise<void> {
  return acquire(
    tx,
    'user',
    userId,
    () => tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR NO KEY UPDATE`,
  );
}

export function lockDriver(tx: Tx, driverId: string): Promise<void> {
  return acquire(
    tx,
    'driver',
    driverId,
    () => tx.$queryRaw`SELECT id FROM "Driver" WHERE id = ${driverId}::uuid FOR UPDATE`,
  );
}

export function lockTrip(tx: Tx, tripId: string): Promise<void> {
  return acquire(
    tx,
    'trip',
    tripId,
    () => tx.$queryRaw`SELECT id FROM "Trip" WHERE id = ${tripId}::uuid FOR UPDATE`,
  );
}

/** Удержание места берёт только эту блокировку, без дня и поездки. */
export function lockSeats(tx: Tx, tripId: string): Promise<void> {
  return acquire(
    tx,
    'seats',
    tripId,
    () => tx.$queryRaw`
      SELECT id FROM "TripSeat" WHERE "tripId" = ${tripId}::uuid ORDER BY "seatNo" FOR UPDATE`,
  );
}
