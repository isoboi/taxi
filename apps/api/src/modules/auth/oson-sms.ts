import { z } from 'zod';

const answerSchema = z.object({
  status: z.string().optional(),
  error: z.object({ code: z.coerce.number(), msg: z.string() }).optional(),
});
const DUPLICATE = 108;

export type OsonSmsOptions = { url: string; token: string; login: string; sender: string };

/** Протокол OsonSMS 2.0.2 от 08.02.2026, https://osonsms.com/docs. Без настоящего токена не проверено. */
export class OsonSms {
  constructor(
    private readonly options: OsonSmsOptions,
    private readonly timeoutMs = 10_000,
  ) {}

  /**
   * txnId свой у каждого сообщения: повтор с ним не отправит SMS второй раз.
   * Текст и телефон идут в адресе запроса, поэтому адрес не попадает ни в журнал, ни в ошибки.
   */
  async send(phone: string, text: string, txnId: string): Promise<void> {
    const url = new URL('/sendsms_v1.php', this.options.url);
    url.search = new URLSearchParams({
      from: this.options.sender,
      phone_number: phone.replace('+', ''),
      msg: text,
      login: this.options.login,
      txn_id: txnId,
      // не хранить текст в базе и кабинете OsonSMS: там может быть код входа
      is_confidential: 'true',
    }).toString();

    const { status, body } = (await this.request(url)) ?? (await this.request(url)) ?? {};
    if (!status) throw new Error('OsonSMS: нет ответа');
    const answer = answerSchema.safeParse(body);
    if (!answer.success) throw new Error(`OsonSMS: непонятный ответ ${status}`);
    const { error } = answer.data;
    // прошлая попытка дошла, потерялся только ответ
    if (error?.code === DUPLICATE) return;
    if (error) throw new Error(`OsonSMS: ${error.code} ${error.msg}`);
    if (status !== 201 || answer.data.status !== 'ok')
      throw new Error(`OsonSMS: непонятный ответ ${status}`);
  }

  /** null значит «связь оборвалась», такой запрос можно повторить. */
  private async request(url: URL): Promise<{ status: number; body: unknown } | null> {
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${this.options.token}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const text = await response.text();
      return { status: response.status, body: parse(text) };
    } catch {
      return null;
    }
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
