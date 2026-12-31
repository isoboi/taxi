import { type ArgumentsHost, Catch, type ExceptionFilter, Logger } from '@nestjs/common';
import { messages } from '@taxi/i18n';
import { type ApiError, ERROR_STATUS, type ErrorCode, redact } from '@taxi/shared';
import { AppError } from './app-error.js';
import { reportError } from './error-reports.js';
import type { HttpRequest, HttpResponse } from './http.js';

const CODE_BY_STATUS: Partial<Record<number, ErrorCode>> = {
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  429: 'RATE_LIMITED',
};

/** Все ошибки уходят в одном виде: docs/05-api.md. Подробности остаются в журнале. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Error');

  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<HttpResponse>();
    const { status, body } = toApiError(error);
    if (status >= 500) {
      const { requestId, method, route } = http.getRequest<HttpRequest>();
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
      this.logger.error(redact(`${requestId ?? '-'} ${text}`));
      reportError(error, {
        requestId: requestId ?? '-',
        route: `${method ?? ''} ${route?.path ?? '-'}`,
      });
    }
    if (response.headersSent) {
      response.end();
      return;
    }
    response.status(status).json(body);
  }
}

function toApiError(error: unknown): { status: number; body: ApiError } {
  if (error instanceof AppError) {
    const { code, message, details } = error;
    return { status: ERROR_STATUS[code], body: { code, message, ...(details && { details }) } };
  }
  const status = statusOf(error);
  const code = status >= 500 ? 'INTERNAL' : (CODE_BY_STATUS[status] ?? 'VALIDATION');
  return { status, body: { code, message: messages.ru.errors[code] } };
}

/** Статус есть у ошибок NestJS и у разбора тела запроса в Express. */
function statusOf(error: unknown): number {
  if (typeof error !== 'object' || error === null) return 500;
  const status =
    'getStatus' in error && typeof error.getStatus === 'function'
      ? (error.getStatus() as unknown)
      : 'status' in error
        ? error.status
        : 500;
  return typeof status === 'number' && status >= 400 && status <= 599 ? status : 500;
}
