import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ENV, type Env } from './common/env.js';
import { LiveAdapter } from './modules/realtime/live.adapter.js';

/** Общее для main.ts и тестов: иначе тесты проверяли бы другой сервер. */
export function configureApp(app: NestExpressApplication): void {
  const env = app.get<Env>(ENV);
  app.disable('x-powered-by');
  // без своего прокси заголовку X-Forwarded-For верить нельзя: им обходят лимит по адресу
  app.set('trust proxy', env.TRUST_PROXY_HOPS);
  app.setGlobalPrefix('v1', { exclude: ['health', 's/:token'] });
  // страница для близких: свой скрипт и библиотека карты, чужих адресов в ней нет
  const map = dirname(createRequire(import.meta.url).resolve('maplibre-gl/package.json'));
  const day = { maxAge: '1d', index: false } as const;
  for (const file of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css'])
    app.useStaticAssets(join(map, 'dist', file), { ...day, prefix: `/s/assets/map/${file}` });
  const own = join(import.meta.dirname, '../assets/share');
  app.useStaticAssets(own, { ...day, maxAge: '5m', prefix: '/s/assets/' });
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
