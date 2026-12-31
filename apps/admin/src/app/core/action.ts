import { signal } from '@angular/core';
import { messages, format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { ApiFailure } from './api-failure';
import { reportError } from './error-reports';

export type ErrorTexts = Partial<Record<ApiFailure['code'], string>>;

export function errorText(error: unknown, texts: ErrorTexts = {}): string {
  if (!(error instanceof ApiFailure)) return messages.ru.errors.INTERNAL;
  const { code, details } = error;
  const own = texts[code];
  if (own) return own;
  if (code === 'NO_CONNECTION') return adminTexts.noConnection;
  const seconds = details['retryAfterSec'];
  if (code === 'RATE_LIMITED' && typeof seconds === 'number')
    return format(adminTexts.wait, { min: Math.ceil(seconds / 60) });
  return messages.ru.errors[code];
}

/** Кнопка, которая ждёт ответ: второй раз не нажать, ошибка видна рядом. */
export class Action {
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  constructor(private readonly texts: ErrorTexts = {}) {}

  async run(work: () => Promise<unknown>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await work();
    } catch (error) {
      reportError(error);
      this.error.set(errorText(error, this.texts));
    } finally {
      this.busy.set(false);
    }
  }
}
