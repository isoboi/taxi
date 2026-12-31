import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { apiErrorSchema, appConfigSchema } from '@taxi/shared';
import { firstValueFrom, Subject, timeout } from 'rxjs';
import type { z, ZodType } from 'zod';
import { ApiFailure } from './api-failure';
import { reportError } from './error-reports';

const WAIT_MS = 30_000;
const mapSchema = appConfigSchema.pick({ mapStyleUrl: true });
const rulesSchema = appConfigSchema.pick({
  dayStart: true,
  dayEnd: true,
  timeStepMin: true,
  bookingDaysAhead: true,
});

export interface ApiCall<Result> {
  /** Ответ проверяем: сервер и админка могли разойтись версиями. */
  result: ZodType<Result>;
  body?: object;
  query?: Record<string, string | number | undefined>;
  /** Idempotency-Key: см. RepeatKey. */
  key?: string;
}

/** Все запросы админки. Адрес тот же, что у страницы: cookie входа браузер приложит сам. */
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);
  /** Сервер ответил, что входа больше нет. */
  readonly expired = new Subject<void>();

  call<Result>(method: string, path: string, call: ApiCall<Result>): Promise<Result> {
    return this.send(method, `/v1/admin${path}`, call);
  }

  /** Адрес карты лежит в общих настройках, вместе с настройками приложений. */
  async mapStyleUrl(): Promise<string | null> {
    return (await this.send('GET', '/v1/config', { result: mapSchema })).mapStyleUrl;
  }

  /** На какие дни и часы записываем. */
  bookingRules(): Promise<z.infer<typeof rulesSchema>> {
    return this.send('GET', '/v1/config', { result: rulesSchema });
  }

  private async send<Result>(method: string, url: string, call: ApiCall<Result>): Promise<Result> {
    const params = Object.fromEntries(
      Object.entries(call.query ?? {}).flatMap(([key, value]) =>
        value === undefined || value === '' ? [] : [[key, value]],
      ),
    );
    let answer: unknown;
    try {
      answer = await firstValueFrom(
        this.http
          .request<unknown>(method, url, {
            body: call.body,
            params,
            ...(call.key && { headers: { 'Idempotency-Key': call.key } }),
          })
          .pipe(timeout(WAIT_MS)),
      );
    } catch (error) {
      throw this.failed(toFailure(error));
    }
    try {
      return call.result.parse(answer);
    } catch (error) {
      // экран покажет общий текст, а нам важно знать, что версии разошлись
      reportError(error);
      throw error;
    }
  }

  /** Снимок. Каждый вызов это запись в журнале просмотров, поэтому ответ храни у себя. */
  async file(path: string): Promise<Blob> {
    try {
      return await firstValueFrom(
        this.http.get(`/v1/admin${path}`, { responseType: 'blob' }).pipe(timeout(WAIT_MS)),
      );
    } catch (error) {
      // отказ тоже приходит файлом, внутри него обычный JSON
      if (error instanceof HttpErrorResponse && error.error instanceof Blob)
        throw this.failed(parseFailure(await error.error.text()));
      throw this.failed(toFailure(error));
    }
  }

  private failed(failure: ApiFailure): ApiFailure {
    if (failure.code === 'UNAUTHORIZED') this.expired.next();
    return failure;
  }
}

function parseFailure(text: string): ApiFailure {
  try {
    const { code, details } = apiErrorSchema.parse(JSON.parse(text));
    return new ApiFailure(code, details);
  } catch {
    return new ApiFailure('NO_CONNECTION');
  }
}

/**
 * Ответ потерялся, человек нажал ещё раз: тот же ключ, и сервер вернёт прежний ответ.
 * Ответ пришёл: следующее нажатие это уже новое действие.
 */
export class RepeatKey {
  private last: { body: string; key: string } | undefined;

  async run<Result>(body: object, send: (key: string) => Promise<Result>): Promise<Result> {
    const text = JSON.stringify(body);
    if (this.last?.body !== text) this.last = { body: text, key: newKey() };
    try {
      const result = await send(this.last.key);
      this.last = undefined;
      return result;
    } catch (error) {
      if (!(error instanceof ApiFailure) || error.code !== 'NO_CONNECTION') this.last = undefined;
      throw error;
    }
  }
}

/** crypto.randomUUID есть только на https, а админку открывают и по адресу в сети. */
function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}

function toFailure(error: unknown): ApiFailure {
  if (error instanceof HttpErrorResponse) {
    const known = apiErrorSchema.safeParse(error.error);
    if (known.success) return new ApiFailure(known.data.code, known.data.details);
  }
  // сервер выключен: вместо нашего ответа приходит пустота или страница прокси
  return new ApiFailure('NO_CONNECTION');
}
