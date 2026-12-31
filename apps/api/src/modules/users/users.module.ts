import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { MoneyModule } from '../money/money.module.js';
import { AccountsService } from './accounts.service.js';
import { MeController } from './me.controller.js';

@Module({
  imports: [FilesModule, MoneyModule],
  controllers: [MeController],
  providers: [AccountsService],
  exports: [AccountsService],
})
export class UsersModule {}
