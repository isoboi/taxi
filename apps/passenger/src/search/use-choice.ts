import { useSession } from '@taxi/mobile';
import { toMinutes } from '@taxi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import { z } from 'zod';
import { type Choice, choiceSchema } from './plan';

const KEY = 'search';
const savedSchema = z.object({ userId: z.string(), choice: choiceSchema });
/** С чего начинает новый человек. */
const START = { day: 'today', time: toMinutes('09:00'), shift: 'min60', seats: 1 } as const;

async function load(userId: string): Promise<Partial<Choice>> {
  try {
    const text = await SecureStore.getItemAsync(KEY);
    const saved = text ? savedSchema.parse(JSON.parse(text)) : null;
    return saved?.userId === userId ? saved.choice : {};
  } catch {
    // испорченная запись не мешает выбрать заново
    return {};
  }
}

/** Последний выбор хранится на телефоне, один на все экраны. Другому человеку его не показываем. */
export function useChoice() {
  const session = useSession();
  const client = useQueryClient();
  const userId = session.status === 'user' ? session.user.id : '';
  const queryKey = ['choice', userId];
  const { data } = useQuery({
    queryKey,
    queryFn: () => load(userId),
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const choice = { ...START, ...data };

  const save = (part: Partial<Choice> & Pick<Choice, 'routeId'>) => {
    const next: Choice = { ...choice, ...part };
    client.setQueryData(queryKey, next);
    void SecureStore.setItemAsync(KEY, JSON.stringify({ userId, choice: next })).catch(
      () => undefined,
    );
  };
  return { choice, ready: data !== undefined, save };
}
