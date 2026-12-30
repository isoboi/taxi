import { z } from 'zod';

const failure = z.object({
  status: z.literal('error'),
  message: z.string().optional(),
  details: z.object({ error: z.string().optional() }).optional(),
});
const ticketsSchema = z.object({
  data: z.array(z.union([z.object({ status: z.literal('ok'), id: z.string() }), failure])),
});
const receiptsSchema = z.object({
  data: z.record(z.string(), z.union([z.object({ status: z.literal('ok') }), failure])),
});

/** Телефон этот адрес больше не принимает: приложение удалили или уведомления запретили. */
const GONE = 'DeviceNotRegistered';

export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, string>;
  channelId: string;
  categoryId?: string;
  priority: 'high' | 'normal';
  sound: 'default' | null;
  interruptionLevel?: 'passive';
  /** Сколько секунд сообщение ждёт выключенный телефон. */
  ttl: number;
}
export type PushResult = { ok: true; id: string } | { ok: false; isGone: boolean; error: string };

/**
 * Протокол Expo Push, https://docs.expo.dev/push-notifications/sending-notifications/.
 * Без настоящего телефона не проверено. Адрес телефона не попадает ни в журнал, ни в ошибки.
 */
export class ExpoPush {
  constructor(
    private readonly url = 'https://exp.host/--/api/v2/push',
    private readonly timeoutMs = 10_000,
  ) {}

  /** Ошибка всего запроса: бросаем, её повторят. Ошибка одного телефона: в ответе. */
  async send(messages: PushMessage[]): Promise<PushResult[]> {
    const { data } = ticketsSchema.parse(await this.post('/send', messages));
    if (data.length !== messages.length) throw new Error('Expo: ответов меньше, чем сообщений');
    return data.map((one) => (one.status === 'ok' ? { ok: true, id: one.id } : toFailure(one)));
  }

  /** Квитанции. Нет в ответе: ещё не готова. */
  async receipts(ids: string[]): Promise<Map<string, PushResult>> {
    const { data } = receiptsSchema.parse(await this.post('/getReceipts', { ids }));
    return new Map(
      Object.entries(data).map(([id, one]) => [
        id,
        one.status === 'ok' ? { ok: true, id } : toFailure(one),
      ]),
    );
  }

  private async post(path: string, body: unknown): Promise<unknown> {
    const response = await fetch(this.url + path, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) throw new Error(`Expo: ответ ${response.status}`);
    return response.json();
  }
}

// message не берём: в нём адрес телефона
const toFailure = ({ details }: z.infer<typeof failure>): PushResult => {
  const error = details?.error ?? 'неизвестная ошибка';
  return { ok: false, isGone: error === GONE, error: `Expo: ${error}` };
};
