import { useIsFocused } from 'expo-router';

const REFRESH_MS = 10_000;

/** SEAT-13: пока экран открыт, данные обновляются сами. До WebSocket (T-206) опрашиваем сервер. */
export function useLive() {
  return { refetchInterval: REFRESH_MS, subscribed: useIsFocused() };
}

/** На сколько часы сервера впереди часов телефона, мс. */
export const withClock = <Result extends { now: string }>(result: Result) => ({
  ...result,
  clockOffset: Date.parse(result.now) - Date.now(),
});
