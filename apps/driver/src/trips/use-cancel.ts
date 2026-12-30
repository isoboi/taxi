import { useApi, useRepeatKey } from '@taxi/mobile';
import { type CancelTrip, type TripCancel, tripCancelSchema } from '@taxi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TRIPS_KEY } from './use-trips';

/** Отмена взятой поездки (CANC-7, CANC-9). Повтор после обрыва второй отмены не добавит. */
export function useCancel(tripId: string) {
  const api = useApi();
  const client = useQueryClient();
  const repeatable = useRepeatKey();
  const path = `/driver/trips/${tripId}`;
  const preview = useQuery({
    queryKey: ['cancel-preview', tripId],
    queryFn: () => api.call(tripCancelSchema, 'GET', `${path}/cancel-preview`),
  });
  const cancel = async (body: CancelTrip): Promise<TripCancel> => {
    const result = await repeatable(body, (key) =>
      api.call(tripCancelSchema, 'POST', `${path}/cancel`, body, key),
    );
    void client.invalidateQueries({ queryKey: TRIPS_KEY });
    // после блокировки «Группы» закрыты
    void client.invalidateQueries({ queryKey: ['driver'] });
    return result;
  };
  return { preview, cancel };
}
