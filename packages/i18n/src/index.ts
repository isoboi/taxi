import ru from './ru.json' with { type: 'json' };
import tg from './tg.json' with { type: 'json' };

export const messages = { ru, tg };
export type Language = keyof typeof messages;
export type Messages = typeof ru;

/** «С {from} до {to}» и значения. Забытое значение остаётся в скобках, чтобы его заметили. */
export function format(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => String(values[key] ?? whole));
}
