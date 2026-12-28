import { Module } from '@nestjs/common';
import { ConfigController } from './config.controller.js';
import { SettingsService } from './settings.service.js';

@Module({
  controllers: [ConfigController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
