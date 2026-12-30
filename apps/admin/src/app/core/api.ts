import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { apiErrorSchema, type ErrorCode } from '@taxi/shared';
import { firstValueFrom, Subject, timeout } from 'rxjs';
import { type ZodType } from 'zod';

const WAIT_MS = 30_000;

export class ApiFailure extends Error {
  constructor(
    readonly code: ErrorCode | 'NO_CONNECTION',
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export interface ApiCall<Result> {
  /** Ответ проверяем: сервер и админка могли разойтись версиями. */
  result: ZodType<Result>;
  body?: object;
  query?: Record<string, string | number | undefined>;
}

/** Все запросы админки. Адрес тот же, что у страницы: cookie входа браузер приложит сам. */
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);
  /** Сервер ответил, что входа больше нет. */
  readonly expired = new Subject<void>();

  async call<Result>(method: string, path: string, call: ApiCall<Result>): Promise<Result> {
    const params = Object.fromEntries(
      Object.entries(call.query ?? {}).flatMap(([key, value]) =>
        value === undefined || value === '' ? [] : [[key, value]],
      ),
    );
    let answer: unknown;
    try {
      answer = await firstValueFrom(
        this.http
          .request<unknown>(method, `/v1/admin${path}`, { body: call.body, params })
          .pipe(timeout(WAIT_MS)),
      );
    } catch (error) {
      const failure = toFailure(error);
      if (failure.code === 'UNAUTHORIZED') this.expired.next();
      throw failure;
    }
    return call.result.parse(answer);
  }
}

function toFailure(error: unknown): ApiFailure {
  if (error instanceof HttpErrorResponse) {
    const known = apiErrorSchema.safeParse(error.error);
    if (known.success) return new ApiFailure(known.data.code, known.data.details);
  }
  // сервер выключен: вместо нашего ответа приходит пустота или страница прокси
  return new ApiFailure('NO_CONNECTION');
}
