import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { SettingsModule } from '../settings/settings.module.js';
import { VersionGuard } from '../settings/version.guard.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { OtpSender } from './otp-sender.js';
import { SessionsService } from './sessions.service.js';
import { StaffAuthController } from './staff-auth.controller.js';
import { StaffAuthService } from './staff-auth.service.js';
import { StaffSecrets } from './staff-secrets.js';
import { StaffService } from './staff.service.js';
import { StaffSessionsService } from './staff-sessions.service.js';
import { TokensService } from './tokens.service.js';

@Module({
  imports: [SettingsModule],
  controllers: [AuthController, StaffAuthController],
  providers: [
    AuthService,
    OtpSender,
    TokensService,
    SessionsService,
    StaffAuthService,
    StaffSecrets,
    StaffService,
    StaffSessionsService,
    // порядок важен: старому приложению сначала «обновите», а не «войдите»
    { provide: APP_GUARD, useClass: VersionGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [TokensService, SessionsService, StaffService, StaffSessionsService],
})
export class AuthModule {}
