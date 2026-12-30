import { ApiFailure, useApi, withClock } from '@taxi/mobile';
import { forgetQuestion } from '@taxi/mobile/push';
import { answeredSchema, questionListSchema, questionViewSchema } from '@taxi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLive } from '../groups/use-live';
import { TRIPS_KEY, tripKey } from '../trips/use-trips';

const questionKey = (id: string) => ['question', id];

export function useQuestion(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: questionKey(id),
    queryFn: async () => withClock(await api.call(questionViewSchema, 'GET', `/questions/${id}`)),
  });
}

const OPEN_KEY = questionKey('open');

/** Вопрос, который ждёт ответа по этой поездке. Уведомление могли смахнуть. */
export function useOpenQuestion(tripId: string, enabled: boolean) {
  const api = useApi();
  const { data } = useQuery({
    queryKey: OPEN_KEY,
    queryFn: () => api.call(questionListSchema, 'GET', '/questions'),
    enabled,
    ...useLive(null, OPEN_KEY),
  });
  return (enabled && data?.items.find((one) => one.tripId === tripId)) || null;
}

/** Ответ водителя. Срок вышел или поездка изменилась: ошибки нет, это покажет сам вопрос. */
export function useAnswer() {
  const api = useApi();
  const client = useQueryClient();
  return async (id: string, tripId: string | null, answer: string) => {
    try {
      await api.call(answeredSchema, 'POST', `/questions/${id}/answer`, { answer });
    } catch (error) {
      if (!(error instanceof ApiFailure) || error.code !== 'QUESTION_CLOSED') throw error;
    }
    await client.invalidateQueries({ queryKey: questionKey(id) });
    void client.invalidateQueries({ queryKey: OPEN_KEY });
    void client.invalidateQueries({ queryKey: TRIPS_KEY });
    if (tripId) void client.invalidateQueries({ queryKey: tripKey(tripId) });
    await forgetQuestion(id).catch(() => undefined);
  };
}
