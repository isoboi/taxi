import { Logger } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import { cleanReport, redact } from '@taxi/shared';

/** Сломанная работа worker повторяется каждые 2 секунды, а число событий в Sentry платное. */
const REPEAT_MS = 5 * 60 * 1000;
const MAX_KNOWN = 500;
const sentAt = new Map<string, number>();

/**
 * Включает отправку ошибок в Sentry. Адреса нет: ошибки остаются только в журнале.
 * Вызывать до создания приложения, иначе падение при запуске не дойдёт.
 */
export function startErrorReports(dsn: string | undefined, app: 'api' | 'worker'): void {
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV ?? 'development',
    initialScope: { tags: { app } },
    // обычный набор собирает адреса, заголовки, запросы к базе и куски кода
    defaultIntegrations: false,
    enableRuntimeChannelInjection: false,
    integrations: [
      Sentry.onUncaughtExceptionIntegration(),
      // strict: процесс завершается, как и без Sentry
      Sentry.onUnhandledRejectionIntegration({ mode: 'strict' }),
    ],
    includeServerName: false,
    sendClientReports: false,
    enhanceFetchErrorMessages: false,
    beforeSend: (event) => ({ ...cleanReport(event), type: undefined }),
  });
}

/** Метки видны в Sentry как есть: только номера и названия, никаких данных людей. */
export function reportError(error: unknown, tags: Record<string, string> = {}): void {
  if (!Sentry.isInitialized()) return;
  const now = performance.now();
  const key = redact(error instanceof Error ? `${error.name} ${error.message}` : String(error));
  const last = sentAt.get(key);
  if (last !== undefined && now - last < REPEAT_MS) return;
  if (sentAt.size >= MAX_KNOWN) sentAt.clear();
  sentAt.set(key, now);
  Sentry.captureException(error, { tags });
}

class DutyAlert extends Error {
  override name = 'DutyAlert';
}

/**
 * Зовёт дежурного: письмо ему шлёт сам Sentry по метке alert (docs/15-server.md, раздел 7).
 * Текст постоянный: по нему Sentry собирает повторы вместе.
 */
export function alertDuty(alert: 'queue' | 'errors' | 'sms' | 'disk' | 'sos', text: string): void {
  new Logger('Duty').error(text);
  reportError(new DutyAlert(text), { alert });
}

/** Дождаться отправки перед выходом. */
export async function stopErrorReports(): Promise<void> {
  await Sentry.close(2000);
}
