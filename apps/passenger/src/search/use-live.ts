import { type Topic, useLiveQuery } from '@taxi/mobile';
import type { QueryKey } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';

/** SEAT-13. paused: человек сейчас меняет данные сам. */
export const useLive = (topic: Topic, queryKey: QueryKey, paused = false) =>
  useLiveQuery({ topic, queryKey, isShown: useIsFocused(), paused });
