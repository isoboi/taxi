import { format, messages } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import type { Attention } from '@taxi/shared';
import { momentText } from '../ui/moment';

export type Case = Attention['items'][number];

const t = adminTexts.summary;

export interface Contact {
  name: string;
  phone: string | null;
  /** Кто это: «водитель», «сзади слева». */
  note: string;
}

const seatNames: Record<number, string> = adminTexts.dispatcher.seats;
const seatsText = (seats: number[]) => seats.map((one) => seatNames[one]).join(', ');

export const caseTitle = (one: Case): string =>
  one.type === 'no_driver' && one.isUrgent ? t.urgent : t.cases[one.type];

export const caseRoute = ({ from, to }: Case): string => `${from.city.ru} → ${to.city.ru}`;

export function caseTime(one: Case): string {
  if (one.departsAt) return momentText(one.departsAt);
  // точного времени ещё нет, есть только крайний срок
  return one.type === 'no_driver' ? format(t.notLater, { time: momentText(one.until) }) : '';
}

/** Кому звонить. */
export function contacts(one: Case): Contact[] {
  switch (one.type) {
    case 'passenger_silent': {
      const rider = { name: one.riderName, phone: one.riderPhone, note: seatsText(one.seats) };
      return one.bookedBy ? [rider, { ...one.bookedBy, note: t.bookedBy }] : [rider];
    }
    case 'no_driver':
      return one.riders.map(({ name, phone, seats }) => ({ name, phone, note: seatsText(seats) }));
    case 'passenger_waiting':
    case 'in_car_dispute':
      return [
        { name: one.riderName, phone: one.riderPhone, note: t.rider },
        { ...one.driver, note: t.driver },
      ];
    case 'driver_document':
    case 'trip_not_completed':
      return [{ ...one.driver, note: format(t.driverOf, { count: one.people }) }];
  }
}

const reasons = messages.ru.driverCancel;
const system = adminTexts.blocks.system;
/** Причины отмены теми же словами, что видит водитель. */
export const cancelReason = (
  reason: 'vehicle_problem' | 'illness' | 'plans_changed' | 'other' | keyof typeof system,
): string =>
  reason === 'no_answer' || reason === 'not_arrived' ? system[reason] : reasons[reason];
