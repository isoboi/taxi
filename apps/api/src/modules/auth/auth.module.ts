import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { SettingsModule } from '../settings/settings.module.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { OtpSender } from './otp-sender.js';
import { TokensService } from './tokens.service.js';

@Module({
  imports: [SettingsModule],
  controllers: [AuthController],
  providers: [AuthService, OtpSender, TokensService, { provide: APP_GUARD, useClass: AuthGuard }],
  exports: [TokensService],
})
export class AuthModule {}
