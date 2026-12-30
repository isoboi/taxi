import { useApi, useRepeatKey } from '@taxi/mobile';
import {
  type AcceptRequest,
  driverTripSchema,
  type WaitingRider,
  waitingRidersSchema,
} from '@taxi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLive } from '../groups/use-live';
import { useSaved, WAITING_KEY } from '../trips/use-trips';

const offersKey = (tripId: string) => [...WAITING_KEY, 'offers', tripId];

/** 2б. Кто ждёт по одному и по двое (DRV-3). */
export function useRequests(routeId: string, date: string) {
  const api = useApi();
  const queryKey = [...WAITING_KEY, routeId, date];
  return useQuery({
    queryKey,
    queryFn: () =>
      api.call(waitingRidersSchema, 'GET', `/driver/requests?routeId=${routeId}&date=${date}`),
    ...useLive({ kind: 'cars', routeId, date }, queryKey),
  });
}

/** «Нашли ещё» (DRV-5). */
export function useOffers(tripId: string) {
  const api = useApi();
  const client = useQueryClient();
  const queryKey = offersKey(tripId);
  const path = `/driver/trips/${tripId}/offers`;
  const view = useQuery({
    queryKey,
    queryFn: () => api.call(waitingRidersSchema, 'GET', path),
    ...useLive({ kind: 'trip', tripId }, queryKey),
  });
  const skip = async (requestId: string) => {
    const left = await api.call(waitingRidersSchema, 'POST', `${path}/${requestId}/skip`);
    // опрос, начатый раньше, вернул бы пропущенного
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, left);
  };
  return { view, skip };
}

/** Взять пассажира. Отправляем то, что было на экране (DRV-14). Ответ: номер машины. */
export function useTake() {
  const api = useApi();
  const saved = useSaved();
  const repeatable = useRepeatKey();
  return async ({ requestId, tripId, departsAt, price }: WaitingRider): Promise<string> => {
    const seen: AcceptRequest = { tripId, departsAt, price };
    const trip = await repeatable({ requestId, seen }, (key) =>
      api.call(driverTripSchema, 'POST', `/driver/requests/${requestId}/accept`, seen, key),
    );
    await saved(trip);
    return trip.id;
  };
}
