import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { SosController } from './sos.controller.js';
import { SosService } from './sos.service.js';

@Module({
  imports: [SettingsModule],
  controllers: [SosController],
  providers: [SosService],
  exports: [SosService],
})
export class SafetyModule {}
