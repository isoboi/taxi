import { Inject, Injectable, Logger } from '@nestjs/common';
import { format, messages } from '@taxi/i18n';
import type { RequestCode } from '@taxi/shared';
import { ENV, type Env } from '../../common/env.js';
import { redact } from '../../common/redact.js';
import { OsonSms } from './oson-sms.js';
import { TelegramGateway } from './telegram-gateway.js';

@Injectable()
export class OtpSender {
  private readonly logger = new Logger('Otp');
  private readonly telegram: TelegramGateway | null;
  private readonly sms: OsonSms | null;

  constructor(@Inject(ENV) env: Env) {
    this.telegram =
      env.OTP_PROVIDER === 'live' ? new TelegramGateway(env.TELEGRAM_GATEWAY_TOKEN ?? '') : null;
    this.sms =
      env.SMS_PROVIDER === 'osonsms'
        ? new OsonSms({
            url: env.SMS_API_URL ?? '',
            token: env.SMS_API_KEY ?? '',
            login: env.SMS_LOGIN ?? '',
            sender: env.SMS_SENDER ?? '',
          })
        : null;
  }

  /** id кода служит номером сообщения у поставщика SMS. */
  async send(
    { phone, channel, language }: RequestCode,
    code: string,
    ttlSec: number,
    id: string,
  ): Promise<void> {
    if (channel === 'telegram' && this.telegram) {
      await this.telegram.sendCode(phone, code, ttlSec);
      return;
    }
    if (channel === 'sms' && this.sms) {
      const { app, sms } = messages[language];
      await this.sms.send(phone, format(sms.code, { app: app.name, code }), id);
      return;
    }
    // сюда попадает только console, на боевом сервере его запрещает parseEnv
    this.logger.log(`${channel}: код входа для ${redact(phone)}: ${code}`);
  }
}
