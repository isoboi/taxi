import { z } from 'zod';

// Asia/Dushanbe это всегда UTC+5, летнего времени нет: docs/04-database.md, раздел 2.
// Считаем сами: на телефонах данные о поясах бывают неполными.
const DUSHANBE_OFFSET_MS = 5 * 60 * 60 * 1000;

/** День по Душанбе в виде 2026-12-26. */
export function serviceDay(at: Date): string {
  return new Date(at.getTime() + DUSHANBE_OFFSET_MS).toISOString().slice(0, 10);
}

/** Сколько минут прошло с полуночи по Душанбе. */
export function serviceMinutes(at: Date): number {
  return Math.floor((at.getTime() + DUSHANBE_OFFSET_MS) / 60_000) % (24 * 60);
}

export function addDays(day: string, count: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + count);
  return at.toISOString().slice(0, 10);
}

/** «09:30» → 570 */
export function toMinutes(time: string): number {
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

/** 570 → «09:30» */
export function toTime(minutes: number): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** Время на часах в Душанбе: 09:30. */
export const timeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** День и минуты с полуночи по Душанбе в момент времени. */
export const atDushanbe = (day: string, minutes: number): Date =>
  new Date(Date.parse(`${day}T00:00:00Z`) - DUSHANBE_OFFSET_MS + minutes * 60_000);
