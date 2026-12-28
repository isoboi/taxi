import { Body, Controller, HttpCode, Ip, Post } from '@nestjs/common';
import {
  type RequestCode,
  type RequestCodeResult,
  refreshSchema,
  requestCodeSchema,
  type Tokens,
  type VerifyCode,
  type VerifyCodeResult,
  verifyCodeSchema,
} from '@taxi/shared';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { Public } from './auth.guard.js';
import { AuthService } from './auth.service.js';

const refreshBody = new ZodValidationPipe(refreshSchema);

@Public()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('code')
  @HttpCode(200)
  code(
    @Body(new ZodValidationPipe(requestCodeSchema)) body: RequestCode,
    @Ip() ip: string,
  ): Promise<RequestCodeResult> {
    return this.auth.requestCode(body, ip);
  }

  @Post('verify')
  @HttpCode(200)
  verify(
    @Body(new ZodValidationPipe(verifyCodeSchema)) body: VerifyCode,
  ): Promise<VerifyCodeResult> {
    return this.auth.verifyCode(body);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@Body(refreshBody) body: { refresh: string }): Promise<Tokens> {
    return this.auth.refresh(body.refresh);
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Body(refreshBody) body: { refresh: string }): Promise<void> {
    return this.auth.logout(body.refresh);
  }
}
