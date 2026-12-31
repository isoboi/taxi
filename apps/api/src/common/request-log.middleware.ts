import { randomUUID } from 'node:crypto';
import { Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import { DutyService } from './duty.service.js';
import type { HttpRequest, HttpResponse } from './http.js';

/** Одна строка на запрос. Шаблон адреса вместо самого адреса: в нём бывают токены и телефоны. */
@Injectable()
export class RequestLogMiddleware implements NestMiddleware {
  private readonly logger = new Logger('Http');

  constructor(private readonly duty: DutyService) {}

  use(request: HttpRequest, response: HttpResponse, next: () => void): void {
    const requestId = randomUUID();
    const startedAt = performance.now();
    request.requestId = requestId;
    response.setHeader('X-Request-Id', requestId);
    response.on('close', () => {
      const path = request.route?.path ?? '(нет такого адреса)';
      const status = response.writableFinished ? response.statusCode : 'оборван';
      // /health Docker спрашивает каждые 5 секунд: доля ошибок людей в нём бы утонула
      if (response.writableFinished && path !== '/health')
        this.duty.countRequest(response.statusCode);
      const ms = Math.round(performance.now() - startedAt);
      this.logger.log(`${requestId} ${request.method} ${path} ${status} ${ms}ms`);
    });
    next();
  }
}
