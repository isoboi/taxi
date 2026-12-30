import { useApi } from '@taxi/mobile';
import { driverTripListSchema, driverTripSchema } from '@taxi/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useLive } from '../groups/use-live';

export const TRIPS_KEY = ['driver-trips'];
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
