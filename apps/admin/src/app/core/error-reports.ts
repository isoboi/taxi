import { ErrorHandler, Injectable } from '@angular/core';
import { cleanReport } from '@taxi/shared';
import { ApiFailure } from './api-failure';

type Sentry = typeof import('@sentry/angular');
let sentry: Promise<Sentry> | undefined;

/** Адрес Sentry вписан в index.html при сборке боевого образа. Пусто: ошибки только в консоли. */
export function startErrorReports(dsn: string | undefined): void {
  if (!dsn) return;
  // отдельным файлом: первый экран не должен ждать
  sentry = import('@sentry/angular').then((loaded) => {
    loaded.init({
      dsn,
      environment: 'production',
      initialScope: { tags: { app: 'admin' } },
      // обычный набор записывает нажатия, адреса и запросы, а там люди и документы
      defaultIntegrations: false,
      sendClientReports: false,
      enhanceFetchErrorMessages: false,
      beforeSend: (event) => ({ ...cleanReport(event), type: undefined }),
    });
    return loaded;
  });
  sentry.catch(() => undefined);
}

/** Отказ сервера не ошибка админки: человек видит его на экране, а сбой сервер запишет сам. */
export function reportError(error: unknown): void {
  if (error instanceof ApiFailure) return;
  if (error instanceof Error && error.cause instanceof ApiFailure) return;
  console.error(error);
  // только раздел: дальше в адресе номера и поиск по телефону
  const page = location.pathname.split('/')[1] || 'home';
  sentry
    ?.then((loaded) => loaded.captureException(error, { tags: { page } }))
    .catch(() => undefined);
}

@Injectable()
export class ReportingErrorHandler implements ErrorHandler {
  handleError(error: unknown): void {
    reportError(error);
  }
}
