import { format } from '@taxi/i18n';
import { useConfig } from '@taxi/mobile';
import { type SeatView, serviceMinutes, toTime, type TripCard, type Window } from '@taxi/shared';
import { type Seat, useMessages } from '@taxi/ui';
import { useNow } from './use-now';

const MINUTE_MS = 60_000;

type TripTime = Pick<TripCard, 'departsAt' | 'window'>;

/** Когда едет машина, в минутах дня. Назначено точное время: начало равно концу. */
export function tripMinutes({ departsAt, window }: TripTime): Window {
  const minutes = (at: string) => serviceMinutes(new Date(at));
  return departsAt
    ? { start: minutes(departsAt), end: minutes(departsAt) }
    : { start: minutes(window.start), end: minutes(window.end) };
}

/** То же, но без времени, в которое уже не выехать. В списке машин его отсекает сервер. */
export function useTimeLeft() {
  const lead = useConfig().data?.minLeadMin ?? 0;
  const earliest = (Math.ceil(useNow().getTime() / MINUTE_MS) + lead) * MINUTE_MS;
  return ({ departsAt, window }: TripTime): Window => {
    const isLate = Date.parse(window.start) < earliest && earliest <= Date.parse(window.end);
    const start = isLate ? new Date(earliest).toISOString() : window.start;
    return tripMinutes({ departsAt, window: { start, end: window.end } });
  };
}

/** «Точное время сообщим» нужно только под промежутком: люди могли сойтись на одной минуте. */
export const isTimeOpen = ({ start, end }: Window) => start !== end;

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
