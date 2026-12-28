import { z } from 'zod';

const answerSchema = z.object({ ok: z.boolean(), error: z.string().optional() });

/** https://core.telegram.org/gateway/api. Проверено по документации 28.12.2026, без настоящего токена. */
export class TelegramGateway {
  constructor(
    private readonly token: string,
    private readonly url = 'https://gatewayapi.telegram.org',
  ) {}

  /** Ошибка значит «код не ушёл»: у номера нет Telegram, кончились деньги, нет связи. */
  async sendCode(phone: string, code: string, ttlSec: number): Promise<void> {
    const response = await fetch(`${this.url}/sendVerificationMessage`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: phone, code, ttl: ttlSec }),
      signal: AbortSignal.timeout(10_000),
    });
    const answer = answerSchema.safeParse(await response.json().catch(() => null));
    if (!answer.success) throw new Error(`Telegram Gateway: непонятный ответ ${response.status}`);
    if (!answer.data.ok) throw new Error(`Telegram Gateway: ${answer.data.error ?? 'отказ'}`);
  }
}
