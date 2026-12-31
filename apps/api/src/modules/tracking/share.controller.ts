import { randomBytes } from 'node:crypto';
import { Controller, Get, Inject, Param, Query, Res } from '@nestjs/common';
import { Clock } from '../../common/clock.js';
import { ENV, type Env } from '../../common/env.js';
import type { HttpResponse } from '../../common/http.js';
import { Public } from '../auth/auth.guard.js';
import { renderSharePage } from './share-page.js';
import { ShareService } from './share.service.js';

/** Страница для близких. Вход не нужен: открыть её может тот, кому прислали ссылку. */
@Public()
@Controller('s')
export class ShareController {
  constructor(
    private readonly share: ShareService,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get(':token')
  async page(
    @Param('token') token: string,
    @Query('l') language: unknown,
    @Query('refresh') refresh: unknown,
    @Res() response: HttpResponse,
  ): Promise<void> {
    const trip = await this.share.find(token);
    const nonce = randomBytes(16).toString('base64');
    const html = renderSharePage(trip, {
      language: language === 'tg' ? 'tg' : 'ru',
      now: this.clock.now(),
      nonce,
      mapStyleUrl: this.env.MAP_STYLE_URL ?? null,
      isRefresh: refresh === '1',
    });
    response.status(trip ? 200 : 404);
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    // в адресе ключ к поездке: другим сайтам, даже карте, его не показываем
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', policy(nonce));
    response.end(html);
  }
}

/** Скрипты только свои. Картинки и кусочки карты приходят с адресов, которые указаны в её стиле. */
const policy = (nonce: string) =>
  [
    "default-src 'none'",
    "script-src 'self'",
    "worker-src 'self' blob:",
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
