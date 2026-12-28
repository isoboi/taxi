import { Controller, Get } from '@nestjs/common';
import { type AppConfig, toAppConfig } from '@taxi/shared';
import { Public } from '../auth/auth.guard.js';
import { SettingsService } from './settings.service.js';

@Public()
@Controller('config')
export class ConfigController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  async get(): Promise<AppConfig> {
    return toAppConfig(await this.settings.load());
  }
}
