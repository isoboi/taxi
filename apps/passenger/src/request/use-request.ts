import { useApi, useRepeatKey } from '@taxi/mobile';
import {
  type AgreeShort,
  type ChangeTime,
  type RequestView,
  requestViewSchema,
} from '@taxi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLive } from '../search/use-live';

export const requestKey = (id: string) => ['request', id];

/** Заявка и действия с ней. Экран выбираем по тому, что ответил сервер. */
export function useRequest(id: string) {
  const api = useApi();
  const client = useQueryClient();
  const repeatable = useRepeatKey();
  const queryKey = requestKey(id);
  const path = `/requests/${id}`;
  const view = useQuery({
    queryKey,
    queryFn: () => api.call(requestViewSchema, 'GET', path),
    ...useLive('requests', queryKey),
  });

  const act = async (
    method: string,
    action: string,
    body?: ChangeTime | AgreeShort,
  ): Promise<RequestView> => {
    const next = await repeatable({ action, body }, (key) =>
      api.call(requestViewSchema, method, `${path}/${action}`, body, key),
    );
    // ответ, который собрали до нажатия, не должен прийти после него
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, next);
    return next;
  };
  return {
    view,
    changeTime: (body: ChangeTime) => act('PATCH', 'time', body),
    agreeShort: (agree: boolean) => act('POST', 'agree-short', { agree }),
    cancel: () => act('POST', 'cancel'),
  };
}
export type RequestActions = ReturnType<typeof useRequest>;
