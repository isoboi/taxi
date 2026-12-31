import type { ErrorCode } from '@taxi/shared';

/** Отказ сервера или нет связи: человек видит причину на экране. */
export class ApiFailure extends Error {
  constructor(
    readonly code: ErrorCode | 'NO_CONNECTION',
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}
