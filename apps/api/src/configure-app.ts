import type { NestExpressApplication } from '@nestjs/platform-express';
import { ENV, type Env } from './common/env.js';
import { LiveAdapter } from './modules/realtime/live.adapter.js';

/** Общее для main.ts и тестов: иначе тесты проверяли бы другой сервер. */
export function configureApp(app: NestExpressApplication): void {
  const env = app.get<Env>(ENV);
  app.disable('x-powered-by');
  // без своего прокси заголовку X-Forwarded-For верить нельзя: им обходят лимит по адресу
  app.set('trust proxy', env.TRUST_PROXY_HOPS);
  app.setGlobalPrefix('v1', { exclude: ['health'] });
  // телефонам CORS не нужен, из браузера ходит только админка
  app.enableCors({
    origin: new URL(env.ADMIN_URL).origin,
    // вход сотрудника в cookie
    credentials: true,
    exposedHeaders: ['X-Request-Id'],
  });
  app.useWebSocketAdapter(new LiveAdapter(app));
  app.enableShutdownHooks();
}
