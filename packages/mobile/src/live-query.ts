import { type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { Topic } from './live';
import { useTopic } from './use-topic';

/** Нет связи для событий: спрашиваем сами. */
const POLL_MS = 10_000;
/** Связь есть. Это запас на случай, если событие потерялось или worker не работает. */
const BACKUP_POLL_MS = 30_000;

interface LiveQueryOptions {
  /** null: событий об этом нет, только опрос. */
  topic: Topic | null;
  queryKey: QueryKey;
  /** Экран открыт. Приложение узнаёт это у expo-router, здесь его нет. */
  isShown: boolean;
  /** Человек сейчас меняет данные сам. */
  paused?: boolean;
}

/** SEAT-13: пока экран открыт, данные обновляются сами. Ответ добавляем к useQuery. */
export function useLiveQuery({ topic, queryKey, isShown, paused = false }: LiveQueryOptions) {
  const client = useQueryClient();
  const state = useRef({ paused, isMissed: false });
  const refresh = async () => {
    if (state.current.paused) state.current.isMissed = true;
    else await client.invalidateQueries({ queryKey });
  };
  useEffect(() => {
    state.current.paused = paused;
    if (paused || !state.current.isMissed) return;
    state.current.isMissed = false;
    void client.invalidateQueries({ queryKey });
  });
  const isReady = useTopic(isShown ? topic : null, refresh);
  return {
    refetchInterval: paused ? (false as const) : isReady ? BACKUP_POLL_MS : POLL_MS,
    subscribed: isShown,
  };
}
