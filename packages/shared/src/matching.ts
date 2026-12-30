import { z } from 'zod';
import type { SeatNo } from './trips.js';

// Подбор без базы и без текущего времени: docs/06-matching-and-timers.md.
// Время здесь: целые минуты, Math.floor(date.getTime() / 60000).

export const shiftSchema = z.enum(['exact', 'min30', 'min60', 'any']);
export type Shift = z.infer<typeof shiftSchema>;

/** SEAT-8: место в своей заявке это пожелание. */
export const seatWishSchema = z.enum(['front', 'back', 'any', 'whole_car']);
export type SeatWish = z.infer<typeof seatWishSchema>;

/** SEAT-9: что делать, если спереди занято. */
export const frontFallbackSchema = z.enum(['back', 'wait_front']);
export type FrontFallback = z.infer<typeof frontFallbackSchema>;

/** Границы в целых минутах. От чего считать, решает тот, кто вызывает. */
export interface Window {
  start: number;
  end: number;
}

export interface Rider {
  id: string;
  createdAt: number;
  wantedAt: number;
  window: Window;
  seatsCount: number;
  wish: SeatWish;
  frontFallback: FrontFallback;
  /** SEAT-10: места, которые менять нельзя. Выбрал сам или группу уже взял водитель. */
  lockedSeats?: SeatNo[];
  /** Где сидит сейчас. При равном выборе остаётся там же. */
  currentSeats?: SeatNo[];
}

export interface Candidate {
  tripId: string;
  window: Window;
  /** Точное время, если уже назначено. */
  departsAt?: number;
  riders: Rider[];
  /** Места, занятые людьми водителя или удерживаемые прямо сейчас. */
  blockedSeats: SeatNo[];
}

/** Кто на каких местах: id заявки и её места. */
export type SeatPlan = Map<string, SeatNo[]>;

export interface Match {
  tripId: string;
  window: Window;
  seats: SeatPlan;
  /** Сколько мест было занято до этой заявки. */
  people: number;
}

const FRONT: SeatNo = 1;
const ALL: SeatNo[] = [FRONT, 2, 3, 4];
const SHIFT_MIN: Record<Exclude<Shift, 'any'>, number> = { exact: 0, min30: 30, min60: 60 };

/** TIME-1: промежуток пассажира. dayStart и dayEnd это границы «Любого» времени. */
export function windowFor(
  wantedAt: number,
  shift: Shift,
  dayStart: number,
  dayEnd: number,
): Window {
  if (shift === 'any') return { start: dayStart, end: dayEnd };
  const minutes = SHIFT_MIN[shift];
  return {
    start: Math.max(dayStart, wantedAt - minutes),
    end: Math.min(dayEnd, wantedAt + minutes),
  };
}

/** DRV-7: сколько водитель со своими людьми готов ждать остальных. */
export const driverWaitSchema = z.enum(['none', 'min30', 'min60', 'until_full']);
export type DriverWait = z.infer<typeof driverWaitSchema>;

const WAIT_MIN: Record<Exclude<DriverWait, 'until_full'>, number> = {
  none: 0,
  min30: 30,
  min60: 60,
};

/** Когда может уехать машина со своими пассажирами. «Пока не наберу»: до конца дня (DRV-12). */
export const waitWindow = (departsAt: number, wait: DriverWait, dayEnd: number): Window => ({
  start: departsAt,
  end: wait === 'until_full' ? dayEnd : Math.min(dayEnd, departsAt + WAIT_MIN[wait]),
});

/** TIME-2: общее время. null: его нет. */
export function intersect(a: Window, b: Window): Window | null {
  const start = Math.max(a.start, b.start);
  const end = Math.min(a.end, b.end);
  return start <= end ? { start, end } : null;
}

const notBefore = (window: Window, earliest: number) =>
  intersect(window, { start: earliest, end: Infinity });

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.slice((sorted.length - 1) >> 1, (sorted.length >> 1) + 1);
  return middle.reduce((sum, value) => sum + value, 0) / middle.length;
}

/**
 * TIME-3: время выезда внутри общего промежутка, ближе всего к желаниям всех.
 * earliest это «сейчас» + min_lead_min. null: промежуток уже прошёл.
 */
export function pickDeparture(
  wanted: number[],
  common: Window,
  roundTo: number,
  earliest: number,
): number | null {
  const window = notBefore(common, earliest);
  if (!window) return null;
  const clamp = (time: number) => Math.min(window.end, Math.max(window.start, time));
  const best = clamp(median(wanted));
  // округление не должно вывести за промежуток: тогда берём круглое время с другой стороны
  const round = [Math.round, Math.ceil, Math.floor]
    .map((to) => to(best / roundTo) * roundTo)
    .find((time) => time >= window.start && time <= window.end);
  return round ?? Math.ceil(best);
}

const hasFront = (seats: SeatNo[]) => seats.includes(FRONT);

/** Сколько раз соседние по номеру места стоят не рядом. Переднее не рядом ни с одним. */
const gaps = (seats: SeatNo[]) =>
  seats.filter((seat, i) => {
    const previous = seats[i - 1];
    return previous !== undefined && (previous === FRONT || seat - previous > 1);
  }).length;

/** SEAT-7: все места рядом, без промежутков. Порядок любой. */
export const areTogether = (seats: SeatNo[]) => gaps([...seats].sort((a, b) => a - b)) === 0;

/** Все наборы по count мест, номера в наборе по возрастанию. */
function combinations(free: SeatNo[], count: number): SeatNo[][] {
  if (count === 0) return [[]];
  return free.flatMap((seat, i) =>
    combinations(free.slice(i + 1), count - 1).map((rest) => [seat, ...rest]),
  );
}

const isWholeCar = ({ seatsCount, wish }: Rider) =>
  seatsCount === ALL.length || wish === 'whole_car';

/** Куда можно посадить человека, лучшее первым. */
function options(rider: Rider, free: SeatNo[]): SeatNo[][] {
  const { lockedSeats, currentSeats = [], seatsCount, wish, frontFallback } = rider;
  if (lockedSeats) return lockedSeats.every((seat) => free.includes(seat)) ? [lockedSeats] : [];
  if (isWholeCar(rider)) return free.length === ALL.length ? [ALL] : [];

  // PRICE-3: место спереди дороже, без просьбы его даём последним. Это важнее, чем сидеть рядом
  const cost = (seats: SeatNo[]) =>
    (hasFront(seats) === (wish === 'front') ? 0 : ALL.length) + gaps(seats);
  const kept = (seats: SeatNo[]) => seats.filter((seat) => currentSeats.includes(seat)).length;
  return combinations(free, seatsCount)
    .filter((seats) => {
      if (wish === 'back') return !hasFront(seats);
      if (wish === 'front' && frontFallback === 'wait_front') return hasFront(seats);
      return true;
    })
    .sort((a, b) => cost(a) - cost(b) || kept(b) - kept(a));
}

/**
 * Рассадить всех или null, если не помещаются. Закреплённые места не трогаем (SEAT-10).
 * Раньше создал заявку, раньше получает место спереди (SEAT-9).
 */
export function planSeats(riders: Rider[], blocked: SeatNo[]): SeatPlan | null {
  const order = [...riders].sort(
    (a, b) =>
      Number(b.lockedSeats !== undefined) - Number(a.lockedSeats !== undefined) ||
      a.createdAt - b.createdAt ||
      (a.id < b.id ? -1 : 1),
  );
  const firstForFront = order.find(({ wish, lockedSeats }) => wish === 'front' && !lockedSeats);
  const frontIsFree =
    !hasFront(blocked) && !order.some(({ lockedSeats }) => lockedSeats && hasFront(lockedSeats));

  const place = ([rider, ...others]: Rider[], free: SeatNo[]): SeatPlan | null => {
    if (!rider) return new Map();
    for (const seats of options(rider, free)) {
      // место спереди нельзя отдать тому, кто подал заявку позже
      if (rider === firstForFront && frontIsFree && !hasFront(seats)) continue;
      const rest = place(
        others,
        free.filter((seat) => !seats.includes(seat)),
      );
      if (rest) return rest.set(rider.id, seats);
    }
    return null;
  };
  return place(
    order,
    ALL.filter((seat) => !blocked.includes(seat)),
  );
}

/**
 * Лучшая поездка для новой заявки или null, если нужно создать новую.
 * Сначала где больше людей, потом где время ближе к желаемому.
 * earliest это «сейчас» + min_lead_min, только для поездок без точного времени.
 */
export function chooseTrip(rider: Rider, candidates: Candidate[], earliest: number): Match | null {
  const fits = candidates.flatMap(({ tripId, window: common, departsAt, riders, blockedSeats }) => {
    const possible =
      departsAt === undefined ? notBefore(common, earliest) : { start: departsAt, end: departsAt };
    const window = possible && intersect(possible, rider.window);
    const seats = window && planSeats([...riders, rider], blockedSeats);
    if (!seats) return [];
    const people = riders.reduce((sum, { seatsCount }) => sum + seatsCount, blockedSeats.length);
    const nearest = Math.min(window.end, Math.max(window.start, rider.wantedAt));
    const match: Match = { tripId, window, seats, people };
    return [{ match, gap: Math.abs(nearest - rider.wantedAt) }];
  });
  fits.sort(
    (a, b) =>
      b.match.people - a.match.people ||
      a.gap - b.gap ||
      (a.match.tripId < b.match.tripId ? -1 : 1),
  );
  return fits[0]?.match ?? null;
}

/**
 * Рассадка, если всех из source перенести в target, или null. Переносим только группу
 * целиком: никто не остаётся без попутчика (TIME-14).
 */
export function planMerge(target: Candidate, source: Candidate, earliest: number): SeatPlan | null {
  const { departsAt } = target;
  // время, которое людям уже сообщили, не меняем (TIME-11)
  if (source.departsAt !== undefined && source.departsAt !== departsAt) return null;
  const fits =
    departsAt === undefined
      ? intersect(target.window, source.window)
      : source.riders.every(({ window }) =>
          intersect(window, { start: departsAt, end: departsAt }),
        );
  if (!fits) return null;
  if (typeof fits === 'object' && !notBefore(fits, earliest)) return null;
  return planSeats([...target.riders, ...source.riders], target.blockedSeats);
}
