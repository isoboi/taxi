import { useSession } from '@taxi/mobile';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { type Choice, choiceSchema } from './plan';

const KEY = 'search';
const savedSchema = z.object({ userId: z.string(), choice: choiceSchema });

/** Последний выбор хранится на телефоне. Другому человеку его не показываем. */
export function useChoice() {
  const session = useSession();
  const userId = session.status === 'user' ? session.user.id : '';
  const [choice, setChoice] = useState<Partial<Choice>>({});
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    void SecureStore.getItemAsync(KEY)
      .then((text) => (text ? savedSchema.parse(JSON.parse(text)) : null))
      // испорченная запись не мешает выбрать заново
      .catch(() => null)
      .then((saved) => {
        if (!active) return;
        if (saved?.userId === userId) setChoice(saved.choice);
        setReady(true);
      });
    return () => {
      active = false;
    };
  }, [userId]);

  const save = (next: Choice) => {
    setChoice(next);
    void SecureStore.setItemAsync(KEY, JSON.stringify({ userId, choice: next })).catch(
      () => undefined,
    );
  };
  return { choice, ready, save };
}
