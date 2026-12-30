import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { DriversController } from './drivers.controller.js';
import { DriverBlocksService } from './driver-blocks.service.js';
import { DriversService } from './drivers.service.js';

@Module({
  imports: [FilesModule, NotificationsModule, SettingsModule],
  controllers: [DriversController],
  providers: [DriverBlocksService, DriversService],
  exports: [DriverBlocksService, DriversService],
})
export class DriversModule {}
