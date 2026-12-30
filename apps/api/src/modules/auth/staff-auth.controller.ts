import { Body, Controller, Get, HttpCode, Ip, Post, Req, Res } from '@nestjs/common';
import {
  type StaffLogin,
  staffLoginSchema,
  type StaffPassword,
  staffPasswordSchema,
  type StaffSessionView,
  staffTotpSchema,
  type TotpSetup,
} from '@taxi/shared';
import type { HttpRequest, HttpResponse } from '../../common/http.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { BeforeTotp, CurrentStaff, Public } from './auth.guard.js';
import { type LoginResult, StaffAuthService } from './staff-auth.service.js';
import { type AuthStaff, StaffSessionsService, toStaffView } from './staff-sessions.service.js';

@BeforeTotp()
@Controller('admin/auth')
export class StaffAuthController {
  constructor(
    private readonly auth: StaffAuthService,
    private readonly sessions: StaffSessionsService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(staffLoginSchema)) body: StaffLogin,
    @Ip() ip: string,
    @Res({ passthrough: true }) response: HttpResponse,
  ): Promise<StaffSessionView> {
    return this.enter(response, await this.auth.login(body, ip));
  }

  @Get('me')
  me(@CurrentStaff() { staff, next, expiresAt }: AuthStaff): StaffSessionView {
    return { staff: toStaffView(staff), next, expiresAt: expiresAt.toISOString() };
  }

  @Post('password')
  @HttpCode(200)
  password(
    @CurrentStaff() current: AuthStaff,
    @Body(new ZodValidationPipe(staffPasswordSchema)) body: StaffPassword,
  ): Promise<StaffSessionView> {
    return this.auth.changePassword(current, body);
  }

  @Post('totp/setup')
  @HttpCode(200)
  setup(@CurrentStaff() current: AuthStaff): Promise<TotpSetup> {
    return this.auth.setupTotp(current);
  }

  @Post('totp')
  @HttpCode(200)
  async totp(
    @CurrentStaff() current: AuthStaff,
    @Body(new ZodValidationPipe(staffTotpSchema)) { code }: { code: string },
    @Res({ passthrough: true }) response: HttpResponse,
  ): Promise<StaffSessionView> {
    return this.enter(response, await this.auth.confirmTotp(current, code));
  }

  /** Без проверки входа: выйти можно и с истёкшим, cookie всё равно надо стереть. */
  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(
    @Req() request: HttpRequest,
    @Res({ passthrough: true }) response: HttpResponse,
  ): Promise<void> {
    await this.auth.logout(this.sessions.tokenOf(request));
    this.sessions.clearCookie(response);
  }

  private enter(response: HttpResponse, { view, token, expiresAt }: LoginResult) {
    this.sessions.setCookie(response, token, expiresAt);
    return view;
  }
}
