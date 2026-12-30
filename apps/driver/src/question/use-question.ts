import { ApiFailure, useApi, withClock } from '@taxi/mobile';
import { forgetQuestion } from '@taxi/mobile/push';
import { answeredSchema, questionViewSchema } from '@taxi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TRIPS_KEY, tripKey } from '../trips/use-trips';

const questionKey = (id: string) => ['question', id];

export function useQuestion(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: questionKey(id),
    queryFn: async () => withClock(await api.call(questionViewSchema, 'GET', `/questions/${id}`)),
  });
}

/** «Да, выезжаю» (CONF-1). Срок вышел или поездка изменилась: ошибки нет, это покажет сам вопрос. */
export function useConfirm() {
  const api = useApi();
  const client = useQueryClient();
  return async (id: string, tripId: string | null) => {
    try {
      await api.call(answeredSchema, 'POST', `/questions/${id}/answer`, { answer: 'yes' });
    } catch (error) {
      if (!(error instanceof ApiFailure) || error.code !== 'QUESTION_CLOSED') throw error;
    }
    await client.invalidateQueries({ queryKey: questionKey(id) });
    void client.invalidateQueries({ queryKey: TRIPS_KEY });
    if (tripId) void client.invalidateQueries({ queryKey: tripKey(tripId) });
    await forgetQuestion(id).catch(() => undefined);
  };
}
