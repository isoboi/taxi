import { messages } from '@taxi/i18n';
import type { ErrorCode } from '@taxi/shared';

/** Ожидаемый отказ. Приложение смотрит на code, message нужен для журнала. */
export class AppError extends Error {
  override readonly name = 'AppError';

  constructor(
    readonly code: ErrorCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(messages.ru.errors[code]);
  }
}
