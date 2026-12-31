import type { Prisma } from '../generated/prisma/client.js';

type Tx = Prisma.TransactionClient;

/** docs/04-database.md, раздел 6. Номер это место в порядке блокировок. */
const RANK = { day: 1, user: 2, staff: 3, driver: 4, trip: 5, seats: 6, question: 7 } as const;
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
async function acquire(
  tx: Tx,
  kind: Kind,
  keys: string[],
  lock: (keys: string[]) => Promise<unknown>,
): Promise<void> {
  const wanted = [...new Set(keys)].filter((key) => !isLocked(tx, kind, key)).sort();
  const [first] = wanted;
  if (first === undefined) return;
  const locks = held.get(tx) ?? [];
  const late = locks.find(
    (other) => RANK[other.kind] > RANK[kind] || (other.kind === kind && other.key > first),
  );
  if (late) throw new Error(`Порядок блокировок: ${kind} ${first} после ${late.kind} ${late.key}`);
  await lock(wanted);
  held.set(tx, [...locks, ...wanted.map((key) => ({ kind, key }))]);
}

/** Поездку создали в этой же транзакции: другие её ещё не видят, ждать некого. */
export function ownNewTrip(tx: Tx, tripId: string): void {
  const kinds = ['trip', 'seats'] as const;
  held.set(tx, [...(held.get(tx) ?? []), ...kinds.map((kind) => ({ kind, key: tripId }))]);
}

/** Маршрут и день: только когда меняется состав поездок. */
export function lockDay(tx: Tx, routeId: string, day: string): Promise<void> {
  const key = `${routeId}:${day}`;
  return acquire(
    tx,
    'day',
    [key],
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
    [userId],
    () => tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR NO KEY UPDATE`,
  );
}

/** То же для того, у кого аккаунта нет: строки в базе у него тоже нет, есть только телефон. */
export function lockPhone(tx: Tx, phone: string): Promise<void> {
  const key = `phone:${phone}`;
  return acquire(
    tx,
    'user',
    [key],
    () => tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`,
  );
}

/** SEAT-14: сотрудник тоже держит места только в одной машине. */
export function lockStaff(tx: Tx, staffId: string): Promise<void> {
  return acquire(
    tx,
    'staff',
    [staffId],
    () => tx.$queryRaw`SELECT id FROM "Staff" WHERE id = ${staffId}::uuid FOR NO KEY UPDATE`,
  );
}

export function lockDriver(tx: Tx, driverId: string): Promise<void> {
  return acquire(
    tx,
    'driver',
    [driverId],
    () => tx.$queryRaw`SELECT id FROM "Driver" WHERE id = ${driverId}::uuid FOR UPDATE`,
  );
}

export const lockTrip = (tx: Tx, tripId: string) => lockTrips(tx, [tripId]);

export function lockTrips(tx: Tx, tripIds: string[]): Promise<void> {
  return acquire(
    tx,
    'trip',
    tripIds,
    (ids) => tx.$queryRaw`
      SELECT id FROM "Trip" WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`,
  );
}

/** Удержание места берёт только человека и эту блокировку, без дня и поездки. */
export function lockSeats(tx: Tx, tripIds: string[]): Promise<void> {
  return acquire(
    tx,
    'seats',
    tripIds,
    (ids) => tx.$queryRaw`
      SELECT id FROM "TripSeat" WHERE "tripId" = ANY(${ids}::uuid[])
       ORDER BY "tripId", "seatNo" FOR UPDATE`,
  );
}

/** Последней: ответ на вопрос меняет поездку, а поездка закрывает вопросы. */
export function lockQuestion(tx: Tx, id: string): Promise<void> {
  return acquire(
    tx,
    'question',
    [id],
    () => tx.$queryRaw`SELECT id FROM "Question" WHERE id = ${id}::uuid FOR UPDATE`,
  );
}
