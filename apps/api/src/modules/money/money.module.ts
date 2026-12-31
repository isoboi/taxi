import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { BalanceService } from './balance.service.js';
import { CommissionRulesService } from './commission-rules.service.js';
import { DriverBalanceController } from './driver-balance.controller.js';

@Module({
  imports: [NotificationsModule, SettingsModule],
  controllers: [DriverBalanceController],
  providers: [BalanceService, CommissionRulesService],
  exports: [BalanceService, CommissionRulesService],
})
export class MoneyModule {}
