import { newKey, useApi } from '@taxi/mobile';
import {
  type HoldSeats,
  holdResultSchema,
  type SeatNo,
  type SeatView,
  type TakeSeats,
  takeResultSchema,
  type TripView,
  tripViewSchema,
} from '@taxi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useLive, withClock } from '../search/use-live';

/** Место держим, но ещё не заняли. У занятого своего места сервер присылает желаемое время. */
export const isHeld = ({ status, wantedTime }: SeatView) =>
  status === 'mine' && wantedTime === undefined;

/** Поездка на схеме и действия с местами. Решает сервер (SEAT-4), телефон только показывает. */
export function useTripSeats(tripId: string) {
  const api = useApi();
  const client = useQueryClient();
  const live = useLive();
  const [busy, setBusy] = useState(false);
  const path = `/trips/${tripId}`;
  const queryKey = ['trip', tripId];
  const view = useQuery({
    queryKey,
    queryFn: async () => withClock(await api.call(tripViewSchema, 'GET', path)),
    ...live,
    // ответ, который собрали до нажатия, не должен прийти после него
    ...(busy && { refetchInterval: false as const }),
  });

  const change = async (part: Partial<TripView & { clockOffset: number }>) => {
    await client.cancelQueries({ queryKey });
    client.setQueryData<typeof view.data>(queryKey, (old) => old && { ...old, ...part });
  };

  // запросы идут по одному: иначе «отпустить» могло бы обогнать «держать»
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = <Result>(job: () => Promise<Result>): Promise<Result> => {
    const result = queue.current.then(job);
    queue.current = result.catch(() => undefined);
    return result;
  };
  const touched = useRef(false);

  const release = () => api.call(z.unknown(), 'DELETE', `${path}/hold`);
  const free = () =>
    change({
      seats: view.data?.seats.map((seat) => (isHeld(seat) ? { ...seat, status: 'free' } : seat)),
      holdExpiresAt: null,
    });

  /** Новый выбор целиком. Пустой: отпускаем. */
  const hold = async (seats: SeatNo[]) => {
    setBusy(true);
    touched.current = true;
    try {
      await inTurn(async () => {
        if (seats.length === 0) {
          await release();
          await free();
          return;
        }
        const body: HoldSeats = { seats };
        const { expiresAt, ...result } = withClock(
          await api.call(holdResultSchema, 'POST', `${path}/hold`, body),
        );
        await change({ ...result, holdExpiresAt: expiresAt });
      });
    } finally {
      setBusy(false);
    }
  };

  const sent = useRef({ body: '', key: '' });
  const take = async (body: TakeSeats) => {
    // тот же запрос ещё раз: ответ мог потеряться, а место уже занято
    const text = JSON.stringify(body);
    if (sent.current.body !== text) sent.current = { body: text, key: newKey() };
    const { key } = sent.current;
    setBusy(true);
    try {
      const result = await inTurn(() =>
        api.call(takeResultSchema, 'POST', `${path}/take`, body, key),
      );
      touched.current = false;
      return result;
    } finally {
      setBusy(false);
    }
  };

  // место могло остаться за человеком с прошлого раза
  const holdsNow = view.data?.seats.some(isHeld) === true;
  useEffect(() => {
    if (holdsNow) touched.current = true;
  }, [holdsNow]);

  // ушёл с экрана: место сразу свободно для других. Свернул приложение: держим до конца времени
  const leave = useRef(() => undefined as void);
  useEffect(() => {
    leave.current = () => {
      void inTurn(async () => {
        if (touched.current) await release();
      }).catch(() => undefined);
      client.removeQueries({ queryKey });
    };
  });
  useEffect(() => () => leave.current(), []);

  return { view, busy, hold, take, change, free };
}
