import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { NoticeComposer } from './composer.service.js';
import { NotificationsService } from './notifications.service.js';
import { PushService } from './push.service.js';
import { NotificationSender } from './sender.service.js';

@Module({
  imports: [SettingsModule],
  providers: [NotificationsService, NoticeComposer, PushService, NotificationSender],
  exports: [NotificationsService, NotificationSender],
})
export class NotificationsModule {}
