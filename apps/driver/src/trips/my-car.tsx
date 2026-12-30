import { format } from '@taxi/i18n';
import { ApiFailure, clock, useCatalog, useErrorText } from '@taxi/mobile';
import {
  CAR_SEATS,
  type DriverTrip,
  type SeatNo,
  serviceDay,
  serviceMinutes,
  toTime,
} from '@taxi/shared';
import {
  Banner,
  Button,
  Card,
  Row,
  type Seat,
  SeatMap,
  Sheet,
  Stepper,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { isDriverClosed } from '../groups/closed';
import { useTimeOn } from '../groups/parts';
import { codeOf } from '../groups/use-groups';
import { useOffers } from '../waiting/use-waiting';
import { useMyCar } from './use-trips';

const SEATS: SeatNo[] = [1, 2, 3, 4];
const MINUTE_MS = 60_000;

/** Схема: имена пассажиров, свои люди и свободные места. */
export function CarSeats({ trip }: { trip: DriverTrip }) {
  const { car: t } = useMessages();
  const seats = SEATS.map((seatNo): Seat => {
    if (trip.ownSeats.includes(seatNo)) return { seatNo, status: 'own', caption: t.own };
    const rider = trip.riders.find((one) => one.seats.includes(seatNo));
    return rider ? { seatNo, status: 'taken', caption: rider.name } : { seatNo, status: 'free' };
  });
  return <SeatMap seats={seats} driver={t.you} />;
}

/** DRV-11, DRV-18: время в пределах, удобных всем. Пассажирам сообщаем один раз, после «Сохранить». */
export function CarTime({
  trip,
  onRefresh,
}: {
  trip: DriverTrip;
  onRefresh: () => Promise<unknown>;
}) {
  const { car: t, groups } = useMessages();
  const { changeTime } = useMyCar(trip.id);
  const timeOn = useTimeOn(serviceDay(new Date(trip.departsAt)));
  const errorText = useErrorText();
  const [draft, setDraft] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { timeRange: range, riders } = trip;
  const now = serviceMinutes(new Date(trip.departsAt));
  const [from, to] = range
    ? [serviceMinutes(new Date(range.start)), serviceMinutes(new Date(range.end))]
    : [now, now];
  const step = range?.stepMin ?? 1;
  // пока выбирал, пределы могли сузиться
  const value = draft === null ? now : Math.min(to, Math.max(from, draft));

  const save = async () => {
    setProblem(null);
    const departsAt = Date.parse(trip.departsAt) + (value - now) * MINUTE_MS;
    try {
      await changeTime(new Date(departsAt).toISOString());
      setDraft(null);
    } catch (error) {
      const code = codeOf(error);
      const free = error instanceof ApiFailure ? error.details.freeFrom : null;
      if (code === 'TRIP_CHANGED') setProblem(t.limits);
      else if (code === 'TIME_CONFLICT' && typeof free === 'string')
        setProblem(format(groups.conflict, { time: timeOn(free) }));
      else setProblem(errorText(error));
      if (code !== 'OFFLINE') await onRefresh();
    }
  };

  return (
    <Card>
      {problem && <Banner text={problem} />}
      {from < to ? (
        <>
          <Stepper
            label={t.time}
            value={toTime(value)}
            canLess={value > from}
            canMore={value < to}
            // по сетке 09:00, 09:30, но края пределов тоже можно выбрать
            onLess={() => setDraft(Math.max(from, (Math.ceil(value / step) - 1) * step))}
            onMore={() => setDraft(Math.min(to, (Math.floor(value / step) + 1) * step))}
          />
          <Txt>{format(t.range, { from: toTime(from), to: toTime(to) })}</Txt>
        </>
      ) : (
        <>
          <Row label={t.time} value={clock(trip.departsAt)} />
          <Txt variant="small" color="muted">
            {range ? t.fixed : t.late}
          </Txt>
        </>
      )}
      {riders.map(({ requestId, name, window }) => {
        const [start, end] = [clock(window.start), clock(window.end)];
        return (
          <Txt key={requestId} variant="small" color="muted">
            {start === end
              ? format(t.riderOnly, { name, time: start })
              : format(t.rider, { name, from: start, to: end })}
          </Txt>
        );
      })}
      {value !== now && (
        <>
          {riders.length > 0 && <Txt variant="small">{t.saveHint}</Txt>}
          <Button label={t.save} onPress={save} />
        </>
      )}
    </Card>
  );
}

/** Есть свободные места: кто подходит и дорога в «Заявки». */
export function CarSearch({ trip }: { trip: DriverTrip }) {
  const { car: t } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const catalog = useCatalog().data;
  const { data, error } = useOffers(trip.id).view;
  const taken = trip.riders.reduce((sum, { seats }) => sum + seats.length, 0);
  const free = CAR_SEATS - taken - trip.ownSeats.length;
  if (free <= 0) return null;
  const found = data?.items.length ?? 0;
  const { id, from, to, departsAt } = trip;
  const route = catalog?.routes.find(
    (one) => one.from.cityId === from.cityId && one.to.cityId === to.cityId,
  );
  return (
    <Card>
      <Txt variant="heading">{found > 0 ? format(t.found, { count: found }) : t.search}</Txt>
      <Txt color="muted">{format(t.free, { count: free })}</Txt>
      {/* документ закончился: новых людей сервер не даст, взятые остаются */}
      {isDriverClosed(error) && <Txt>{errorText(error)}</Txt>}
      {found > 0 && (
        <Button
          label={t.look}
          accessibilityLabel={`${t.look}: ${format(t.found, { count: found })}`}
          onPress={() => router.push({ pathname: '/trip/[id]/offers', params: { id } })}
        />
      )}
      <Button
        variant="secondary"
        label={t.more}
        onPress={() =>
          router.dismissTo({
            pathname: '/',
            params: {
              tab: 'requests',
              ...(route && { routeId: route.id }),
              date: serviceDay(new Date(departsAt)),
              at: String(Date.now()),
            },
          })
        }
      />
    </Card>
  );
}

/** DRV-19: пока пассажиров сервиса нет, машину можно снять. */
export function Withdraw({ id, onRefresh }: { id: string; onRefresh: () => Promise<unknown> }) {
  const { car: t } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const { withdraw } = useMyCar(id);
  const [isOpen, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const press = async () => {
    setProblem(null);
    try {
      await withdraw();
      setOpen(false);
      router.dismissTo('/trips');
    } catch (error) {
      setProblem(codeOf(error) === 'TRIP_CHANGED' ? t.seated : errorText(error));
      if (codeOf(error) !== 'OFFLINE') await onRefresh();
    }
  };
  return (
    <>
      <Button variant="text" label={t.withdraw} onPress={() => setOpen(true)} />
      <Sheet visible={isOpen} title={t.withdrawTitle} onClose={() => setOpen(false)}>
        {problem && <Banner text={problem} />}
        <Txt>{t.withdrawText}</Txt>
        <Button variant="danger" label={t.withdraw} onPress={press} />
        <Button variant="secondary" label={t.keep} onPress={() => setOpen(false)} />
      </Sheet>
    </>
  );
}
