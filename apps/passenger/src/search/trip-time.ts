import { format } from '@taxi/i18n';
import { type SeatView, serviceMinutes, toTime, type TripCard, type Window } from '@taxi/shared';
import { type Seat, useMessages } from '@taxi/ui';

type TripTime = Pick<TripCard, 'departsAt' | 'window'>;

/** Когда едет машина, в минутах дня. Назначено точное время: начало равно концу. */
export function tripMinutes({ departsAt, window }: TripTime): Window {
  const minutes = (at: string) => serviceMinutes(new Date(at));
  return departsAt
    ? { start: minutes(departsAt), end: minutes(departsAt) }
    : { start: minutes(window.start), end: minutes(window.end) };
}

/** «Выезд в 10:00» или «С 09:00 до 10:00». */
export function useTimeText() {
  const { trip: t } = useMessages();
  return ({ start, end }: Window) =>
    start === end
      ? format(t.departAt, { time: toTime(start) })
      : format(t.between, { from: toTime(start), to: toTime(end) });
}

/** Место с сервера для схемы салона. */
export const toSeat = ({ seatNo, status }: Pick<SeatView, 'seatNo' | 'status'>): Seat => ({
  seatNo,
  status: status === 'mine' ? 'own' : status,
});
