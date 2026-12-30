import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { CleanupService } from './cleanup.service.js';

@Module({ imports: [SettingsModule], providers: [CleanupService] })
export class CleanupModule {}
