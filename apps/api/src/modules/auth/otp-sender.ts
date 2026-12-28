import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RequestCode } from '@taxi/shared';
import { ENV, type Env } from '../../common/env.js';
import { redact } from '../../common/redact.js';
import { TelegramGateway } from './telegram-gateway.js';

@Injectable()
export class OtpSender {
  private readonly logger = new Logger('Otp');
  private readonly telegram: TelegramGateway | null;
  private readonly smsProvider: string;

  constructor(@Inject(ENV) env: Env) {
    this.telegram =
      env.OTP_PROVIDER === 'live' ? new TelegramGateway(env.TELEGRAM_GATEWAY_TOKEN ?? '') : null;
    this.smsProvider = env.SMS_PROVIDER;
  }

  async send({ phone, channel }: RequestCode, code: string, ttlSec: number): Promise<void> {
    if (channel === 'telegram' && this.telegram) {
      await this.telegram.sendCode(phone, code, ttlSec);
      return;
    }
    if (channel === 'sms' && this.smsProvider !== 'console')
      throw new Error(`SMS через «${this.smsProvider}» ещё не подключены, поставщик будет в T-008`);
    // сюда попадает только console, на боевом сервере его запрещает parseEnv
    this.logger.log(`${channel}: код входа для ${redact(phone)}: ${code}`);
  }
}
