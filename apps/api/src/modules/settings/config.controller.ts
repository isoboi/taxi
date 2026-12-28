import { Controller, Get } from '@nestjs/common';
import { type AppConfig, toAppConfig } from '@taxi/shared';
import { SettingsService } from './settings.service.js';

@Controller('config')
export class ConfigController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  async get(): Promise<AppConfig> {
    return toAppConfig(await this.settings.load());
  }
}
