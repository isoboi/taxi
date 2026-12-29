import { useEffect, useRef, useState } from 'react';
import { useLiveConnection } from './app-provider';
import { type Topic, topicKey } from './live';

/**
 * Слушает перемены, пока topic задан. true: сервер сообщит сам, часто опрашивать не нужно.
 * refresh не запускается второй раз, пока не закончил: событий бывает много подряд.
 */
export function useTopic(topic: Topic | null, refresh: () => Promise<unknown>): boolean {
  const live = useLiveConnection();
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const latest = useRef({ topic, refresh });
  useEffect(() => {
    latest.current = { topic, refresh };
  });

  const key = topic && topicKey(topic);
  useEffect(() => {
    const current = latest.current.topic;
    if (!key || !current) return;
    let isRunning = false;
    let isMissed = false;
    let isOver = false;
    const run = async () => {
      if (isRunning) {
        isMissed = true;
        return;
      }
      isRunning = true;
      do {
        isMissed = false;
        await latest.current.refresh().catch(() => undefined);
      } while (isMissed && !isOver);
      isRunning = false;
    };
    const stop = live.watch(current, {
      onChange: () => void run(),
      onReady: (ready) => setReadyKey(ready ? key : null),
    });
    return () => {
      isOver = true;
      stop();
      setReadyKey(null);
    };
  }, [live, key]);
  return key !== null && readyKey === key;
}
