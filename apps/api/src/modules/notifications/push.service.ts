import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../../common/env.js';
import { ExpoPush, type PushMessage, type PushResult } from './expo-push.js';

@Injectable()
export class PushService {
  private readonly logger = new Logger('Push');
  private readonly expo: ExpoPush | null;

  constructor(@Inject(ENV) env: Env) {
    this.expo = env.PUSH_PROVIDER === 'expo' ? new ExpoPush() : null;
  }

  async send(messages: PushMessage[]): Promise<PushResult[]> {
    if (this.expo) return this.expo.send(messages);
    for (const { title, body, channelId } of messages)
      this.logger.log(`[${channelId}] ${title}. ${body}`);
    return messages.map(() => ({ ok: true, id: randomUUID() }));
  }

  async receipts(ids: string[]): Promise<Map<string, PushResult>> {
    if (this.expo) return this.expo.receipts(ids);
    return new Map(ids.map((id) => [id, { ok: true, id }]));
  }
}
