import { Controller, Get, Inject } from '@nestjs/common';
import { type AppConfig, toAppConfig } from '@taxi/shared';
import { ENV, type Env } from '../../common/env.js';
import { Public } from '../auth/auth.guard.js';
import { SettingsService } from './settings.service.js';
import { AnyVersion } from './version.guard.js';

@Public()
@AnyVersion()
@Controller('config')
export class ConfigController {
  constructor(
    private readonly settings: SettingsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get()
  async get(): Promise<AppConfig> {
    return toAppConfig(await this.settings.load(), this.env.MAP_STYLE_URL ?? null);
  }
}
