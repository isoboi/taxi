import { z } from 'zod';

export const shiftSchema = z.enum(['exact', 'min30', 'min60', 'any']);
export type Shift = z.infer<typeof shiftSchema>;

/** Границы в целых минутах. От чего считать, решает тот, кто вызывает. */
export interface Window {
  start: number;
  end: number;
}

const SHIFT_MIN: Record<Exclude<Shift, 'any'>, number> = { exact: 0, min30: 30, min60: 60 };

/** TIME-1: промежуток пассажира. dayStart и dayEnd это границы «Любого» времени. */
export function windowFor(
  wantedAt: number,
  shift: Shift,
  dayStart: number,
  dayEnd: number,
): Window {
  if (shift === 'any') return { start: dayStart, end: dayEnd };
  const minutes = SHIFT_MIN[shift];
  return {
    start: Math.max(dayStart, wantedAt - minutes),
    end: Math.min(dayEnd, wantedAt + minutes),
  };
}
