import { useEffect, useState } from 'react';

const TICK_MS = 15_000;

/** Время телефона, обновляется само: прошедшее время становится недоступным и без нажатий. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}
