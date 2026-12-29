import { type Topic, useTopic } from '@taxi/mobile';
import { type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useEffect, useRef } from 'react';

/** Нет связи для событий: спрашиваем сами. */
const POLL_MS = 10_000;
/** Связь есть, но удержание кончается без события: о нём скажут таймеры (T-402). */
const BACKUP_POLL_MS = 30_000;

/** SEAT-13: пока экран открыт, данные обновляются сами. paused: человек сейчас меняет их сам. */
export function useLive(topic: Topic, queryKey: QueryKey, paused = false) {
  const client = useQueryClient();
  const subscribed = useIsFocused();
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
  const isReady = useTopic(subscribed ? topic : null, refresh);
  return {
    refetchInterval: paused ? (false as const) : isReady ? BACKUP_POLL_MS : POLL_MS,
    subscribed,
  };
}

/** На сколько часы сервера впереди часов телефона, мс. */
export const withClock = <Result extends { now: string }>(result: Result) => ({
  ...result,
  clockOffset: Date.parse(result.now) - Date.now(),
});
