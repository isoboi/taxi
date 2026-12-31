import { type CanActivate, type ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { appSchema, isOlder } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import type { HttpRequest } from '../../common/http.js';
import { SettingsService } from './settings.service.js';

const ANY_VERSION = 'version:any';

/** Метод работает и у старого приложения: помощь и сами настройки. */
export const AnyVersion = () => SetMetadata(ANY_VERSION, true);

/** Старое приложение просим обновить. Без X-App пришли не из приложения: админка, сайт. */
@Injectable()
export class VersionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly settings: SettingsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // у сообщений WebSocket заголовков нет, данные приложение всё равно берёт запросом
    if (context.getType() !== 'http') return true;
    const { headers } = context.switchToHttp().getRequest<HttpRequest>();
    const app = appSchema.safeParse(headers['x-app']).data;
    const targets = [context.getHandler(), context.getClass()];
    if (!app || this.reflector.getAllAndOverride<boolean | undefined>(ANY_VERSION, targets))
      return true;
    const { min_version_driver, min_version_passenger } = await this.settings.load();
    const minVersion = app === 'driver' ? min_version_driver : min_version_passenger;
    const current = headers['x-app-version'];
    if (isOlder(typeof current === 'string' ? current : undefined, minVersion))
      throw new AppError('UPDATE_REQUIRED', { minVersion });
    return true;
  }
}
