import { format, messages } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { type AdminTrip, type AdminTripCard, serviceMinutes, somoni, toTime } from '@taxi/shared';
import { dayText } from '../drivers/driver-texts';
import { cancelReason } from '../summary/case-texts';
import { momentText } from '../ui/moment';

type Rider = AdminTrip['riders'][number];
type TripEvent = AdminTrip['events'][number];
type Question = AdminTrip['questions'][number];

const t = adminTexts.trips;
const seatNames: Record<number, string> = adminTexts.dispatcher.seats;
const clock = (at: string) => toTime(serviceMinutes(new Date(at)));

export const tripRoute = ({ from, to }: Pick<AdminTripCard, 'from' | 'to'>): string =>
  `${from.city.ru} → ${to.city.ru}`;

/** Точное время, а пока его нет, промежуток. */
export const tripTime = ({ departsAt, date, window }: AdminTripCard): string =>
  departsAt
    ? momentText(departsAt)
    : `${dayText(date)}, ${format(t.window, { from: clock(window.start), to: clock(window.end) })}`;

/** Цвет метки: см. .tag в styles.scss. */
export const TRIP_TAGS = {
  gathering: 'pending',
  full: 'pending',
  assigned: 'approved',
  confirmed: 'approved',
  boarding: 'approved',
  in_progress: 'approved',
  completed: '',
  cancelled: 'rejected',
} satisfies Record<AdminTripCard['status'], string>;

export const seatsText = (seats: readonly number[]): string =>
  seats.map((one) => seatNames[one]).join(', ');
export const moneyText = (sum: number): string =>
  format(adminTexts.dispatcher.price, { sum: somoni(sum) });

/** Чего нет в словаре, то показываем как есть: сервер мог обновиться раньше страницы. */
const known = (texts: Record<string, string>, key: string) => texts[key] ?? key;

export const eventText = ({ type }: TripEvent): string => known(t.events, type);
export const noticeText = (type: string): string => known(t.notices, type);

export function actorText({ kind, name }: TripEvent['actor']): string {
  if (kind === 'system') return t.system;
  return name ? `${name}, ${t.kinds[kind]}` : t.kinds[kind];
}

const driverReasons = [
  'vehicle_problem',
  'illness',
  'plans_changed',
  'other',
  'no_answer',
  'not_arrived',
] as const;

export function reasonText({ type, reason }: TripEvent): string | null {
  if (!reason) return null;
  if (type === 'driver_cancelled') {
    const own = driverReasons.find((one) => one === reason);
    return own ? cancelReason(own) : reason;
  }
  // причина сотрудника это его собственный текст
  return type === 'left' ? known(t.reasons, reason) : reason;
}

export function answerText({ answer }: Question): string | null {
  if (!answer) return null;
  const min = /^wait_(\d+)$/.exec(answer)?.[1];
  return min ? format(t.waitAnswer, { min }) : known(t.answers, answer);
}

export const riderName = ({ riders }: AdminTrip, requestId: string | null): string | null =>
  riders.find((one) => one.requestId === requestId)?.name ?? null;

export const noShowText = ({ isLateCancel }: Rider['noShows'][number]): string =>
  isLateCancel ? t.lateCancel : t.missed;

/** Отказы сервера словами для сотрудника: обычные тексты написаны для пассажира и водителя. */
export const TRIP_ERRORS = { TRIP_CLOSED: t.late, TRIP_CHANGED: t.changed } as const;
export const ASSIGN_ERRORS = {
  ...TRIP_ERRORS,
  TIME_CONFLICT: t.driverBusy,
  LOW_BALANCE: t.driverLowBalance,
  FORBIDDEN: t.driverIsRider,
  DRIVER_BLOCKED: t.blockedDriver,
  DOCUMENT_EXPIRED: t.expiredDriver,
  DRIVER_NOT_APPROVED: t.notApproved,
  NOT_FOUND: messages.ru.errors.NOT_FOUND,
} as const;
