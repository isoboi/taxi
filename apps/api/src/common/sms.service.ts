import { Inject, Injectable, Logger } from '@nestjs/common';
import { redact } from '@taxi/shared';
import { ENV, type Env } from './env.js';
import { alertDuty } from './error-reports.js';
import { OsonSms } from './oson-sms.js';

/** Один отказ бывает из-за неверного номера, столько подряд значит, что не уходит ничего. */
const FAILS_IN_ROW = 3;

/** SMS с кодом входа и уведомления. */
@Injectable()
export class SmsService {
  private readonly logger = new Logger('Sms');
  private readonly oson: OsonSms | null;
  private failed = 0;

  constructor(@Inject(ENV) env: Env) {
    this.oson =
      env.SMS_PROVIDER === 'osonsms'
        ? new OsonSms({
            url: env.SMS_API_URL ?? '',
            token: env.SMS_API_KEY ?? '',
            login: env.SMS_LOGIN ?? '',
            sender: env.SMS_SENDER ?? '',
          })
        : null;
  }

  /** id свой у каждого сообщения: повтор с ним не уйдёт второй раз. */
  async send(phone: string, text: string, id: string): Promise<void> {
    if (this.oson) {
      try {
        await this.oson.send(phone, text, id);
        this.failed = 0;
      } catch (error) {
        this.failed += 1;
        if (this.failed >= FAILS_IN_ROW) alertDuty('sms', 'SMS не уходят');
        throw error;
      }
      return;
    }
    // сюда попадает только console, на боевом сервере его запрещает parseEnv
    this.logger.log(`для ${redact(phone)}: ${redact(text)}`);
  }
}
