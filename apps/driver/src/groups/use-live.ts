import { type Topic, useLiveQuery } from '@taxi/mobile';
import type { QueryKey } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';

/** Пока экран открыт, данные обновляются сами. null: событий об этом нет, только опрос. */
export const useLive = (topic: Topic | null, queryKey: QueryKey) =>
  useLiveQuery({ topic, queryKey, isShown: useIsFocused() });
