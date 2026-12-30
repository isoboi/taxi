import { ApiFailure, useApi, useRepeatKey } from '@taxi/mobile';
import {
  type AcceptGroup,
  driverTripSchema,
  type GroupCard,
  groupsResultSchema,
  type GroupView,
  groupViewSchema,
} from '@taxi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { TRIPS_KEY, tripKey } from '../trips/use-trips';
import { useLive } from './use-live';

export function useGroups(routeId: string, date: string) {
  const api = useApi();
  const queryKey = ['groups', routeId, date];
  return useQuery({
    queryKey,
    queryFn: () =>
      api.call(groupsResultSchema, 'GET', `/driver/groups?routeId=${routeId}&date=${date}`),
    ...useLive({ kind: 'cars', routeId, date }, queryKey),
  });
}

const GONE_MS = 5000;

/**
 * Группы, которые только что пропали из списка: карточка не исчезает из-под пальца.
 * Почему пропала, приложение не знает: взял другой водитель или пассажир отменил заявку.
 */
export function useGone(items: GroupCard[] | undefined): GroupCard[] {
  const client = useQueryClient();
  const before = useRef<GroupCard[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [gone, setGone] = useState<GroupCard[]>([]);
  useEffect(() => {
    if (!items) return;
    const lost = before.current.filter(
      ({ id }) =>
        !items.some((item) => item.id === id) &&
        // эту взял он сам
        !client.getQueryData(tripKey(id)),
    );
    before.current = items;
    if (lost.length === 0) return;
    setGone((all) => [...all, ...lost]);
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setGone((all) => all.filter((one) => !lost.includes(one)));
    }, GONE_MS);
    timers.current.add(timer);
  }, [client, items]);
  useEffect(() => {
    const { current } = timers;
    return () => current.forEach(clearTimeout);
  }, []);
  return gone.filter(({ id }) => !items?.some((item) => item.id === id));
}

/** Состав группы и взятие. Кому досталась группа, решает сервер (DRV-8). */
export function useGroup(id: string) {
  const api = useApi();
  const client = useQueryClient();
  const repeatable = useRepeatKey();
  const queryKey = ['group', id];
  const view = useQuery({
    queryKey,
    queryFn: () => api.call(groupViewSchema, 'GET', `/driver/groups/${id}`),
    ...useLive({ kind: 'trip', tripId: id }, queryKey),
  });
  /** DRV-14: отправляем то, что было на экране. */
  const accept = async ({ version, departsAt }: GroupView) => {
    const seen: AcceptGroup = { version, departsAt };
    const trip = await repeatable(seen, (key) =>
      api.call(driverTripSchema, 'POST', `/driver/groups/${id}/accept`, seen, key),
    );
    client.setQueryData(tripKey(id), trip);
    void client.invalidateQueries({ queryKey: TRIPS_KEY });
  };
  return { view, accept };
}

export const codeOf = (error: unknown) => (error instanceof ApiFailure ? error.code : null);
