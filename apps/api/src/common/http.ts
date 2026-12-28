import type { IncomingMessage, ServerResponse } from 'node:http';

/** То немногое из Express, что нужно серверу напрямую. */
export interface HttpRequest extends IncomingMessage {
  requestId?: string;
  /** Шаблон адреса, например /v1/trips/:id. Нет, если адрес не найден. */
  route?: { path: string };
}

export interface HttpResponse extends ServerResponse {
  status(code: number): this;
  json(body: unknown): this;
}
