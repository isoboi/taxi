// Asia/Dushanbe это всегда UTC+5, летнего времени нет: docs/04-database.md, раздел 2.
// Считаем сами: на телефонах данные о поясах бывают неполными.
const DUSHANBE_OFFSET_MS = 5 * 60 * 60 * 1000;

/** День по Душанбе в виде 2026-12-26. */
export function serviceDay(at: Date): string {
  return new Date(at.getTime() + DUSHANBE_OFFSET_MS).toISOString().slice(0, 10);
}
