import { useApi, useRepeatKey } from '@taxi/mobile';
import {
  type ChangeDeparture,
  type CreateCar,
  type DriverTrip,
  driverTripListSchema,
  driverTripSchema,
} from '@taxi/shared';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { z } from 'zod';
import { useLive } from '../groups/use-live';

export const TRIPS_KEY = ['driver-trips'];
/** «Заявки» и «Нашли ещё». */
export const WAITING_KEY = ['waiting'];
export const tripKey = (id: string) => ['driver-trip', id];

export function useActiveTrips() {
  const api = useApi();
  const queryKey = [...TRIPS_KEY, 'active'];
  return useQuery({
    queryKey,
    // больше 50 поездок вперёд не бывает: между ними дорога и отдых (DRV-9)
    queryFn: () => api.call(driverTripListSchema, 'GET', '/driver/trips?scope=active&limit=50'),
    ...useLive(null, queryKey),
  });
}

export function usePastTrips() {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: [...TRIPS_KEY, 'past'],
    queryFn: ({ pageParam }) =>
      api.call(
        driverTripListSchema,
        'GET',
        `/driver/trips?scope=past${pageParam ? `&cursor=${pageParam}` : ''}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: ({ nextCursor }) => nextCursor,
    // прошлые сами не меняются: обновляем, когда человек открыл экран
    subscribed: useIsFocused(),
  });
}

/** Своя взятая поездка. Чужую сервер не покажет. */
export function useTrip(id: string) {
  const api = useApi();
  const queryKey = tripKey(id);
  return useQuery({
    queryKey,
    queryFn: () => api.call(driverTripSchema, 'GET', `/driver/trips/${id}`),
    ...useLive({ kind: 'trip', tripId: id }, queryKey),
  });
}

/** Сервер вернул новую поездку: показываем её сразу, списки обновятся следом. */
export function useSaved() {
  const client = useQueryClient();
  return async (trip: DriverTrip) => {
    const queryKey = tripKey(trip.id);
    // опрос, начатый до изменения, вернул бы старое
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, trip);
    void client.invalidateQueries({ queryKey: TRIPS_KEY });
    void client.invalidateQueries({ queryKey: WAITING_KEY });
  };
}

/** «Свои пассажиры» (DRV-7). Повтор после обрыва второй машины не создаёт. */
export function useCreateCar() {
  const api = useApi();
  const saved = useSaved();
  const repeatable = useRepeatKey();
  return async (car: CreateCar): Promise<string> => {
    const trip = await repeatable(car, (key) =>
      api.call(driverTripSchema, 'POST', '/driver/trips', car, key),
    );
    await saved(trip);
    return trip.id;
  };
}

/** Время «Моей машины» (DRV-11) и снятие (DRV-19). */
export function useMyCar(id: string) {
  const api = useApi();
  const client = useQueryClient();
  const saved = useSaved();
  const repeatable = useRepeatKey();
  const changeTime = async (departsAt: string) => {
    const body: ChangeDeparture = { departsAt };
    const path = `/driver/trips/${id}/time`;
    await saved(
      await repeatable(body, (key) => api.call(driverTripSchema, 'PATCH', path, body, key)),
    );
  };
  const withdraw = async () => {
    await repeatable('withdraw', (key) =>
      api.call(z.undefined(), 'POST', `/driver/trips/${id}/withdraw`, undefined, key),
    );
    void client.invalidateQueries({ queryKey: TRIPS_KEY });
  };
  return { changeTime, withdraw };
}
