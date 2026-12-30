import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import { redact } from '../../common/redact.js';
import { SmsService } from '../../common/sms.service.js';
import { type Notification, Prisma } from '../../generated/prisma/client.js';
import { type Message, NoticeComposer } from './composer.service.js';
import { PushService } from './push.service.js';
import { isNotice, NOTICES } from './types.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const BATCH = 20;
/** Пауза после каждой неудачи. Кончились паузы: больше не пробуем. */
const PAUSES_MS = [10 * SECOND, 30 * SECOND, 2 * MINUTE, 5 * MINUTE];
const MAX_ATTEMPTS = PAUSES_MS.length + 1;
/** Процесс умер посреди отправки: через столько строку возьмут снова. */
const LEASE_MS = 2 * MINUTE;
/** Когда квитанции готовы и сколько живут, пишет Expo. */
const RECEIPT_AFTER_MS = 15 * MINUTE;
const RECEIPTS_LIVE_MS = 24 * HOUR;
const RECEIPTS_BATCH = 200;

const ticketsSchema = z.array(z.object({ id: z.string(), deviceId: z.string() }));

/** Очередь это сама таблица Notification: перезапуск worker и Redis ничего не теряет. */
@Injectable()
export class NotificationSender {
  private readonly logger = new Logger('Notifications');

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly composer: NoticeComposer,
    private readonly push: PushService,
    private readonly sms: SmsService,
  ) {}

  /** Отправляет одну пачку. Ответ: сколько взяли, 0 значит очередь пуста. */
  async sendBatch(): Promise<number> {
    const now = this.clock.now();
    const claimed = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE "Notification" SET attempts = attempts + 1,
        "nextAttemptAt" = ${new Date(now.getTime() + LEASE_MS)}
      WHERE id IN (
        SELECT id FROM "Notification"
        WHERE status = 'pending' AND "nextAttemptAt" <= ${now}
        ORDER BY "nextAttemptAt" LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
      ) RETURNING id`;
    const notices = await this.prisma.notification.findMany({
      where: { id: { in: claimed.map(({ id }) => id) } },
    });
    await Promise.all(notices.map((notice) => this.send(notice)));
    return notices.length;
  }

  private async send(notice: Notification): Promise<void> {
    try {
      // умирал посреди отправки столько раз, что дело, видимо, в самом сообщении
      if (notice.attempts > MAX_ATTEMPTS) return await this.giveUp(notice, 'попытки кончились');
      const message = await this.composer.compose(notice);
      if (typeof message === 'string')
        return await this.finish(notice, { status: 'skipped', error: message });
      if (notice.channel === 'push') return await this.sendPush(notice, message);
      if (!notice.phone) return await this.giveUp(notice, 'нет телефона');
      await this.sms.send(notice.phone, message.sms, notice.id);
      await this.finish(notice, { status: 'sent', sentAt: this.clock.now(), error: null });
    } catch (error) {
      await this.retry(notice, error).catch((failure: unknown) =>
        // база не отвечает: строку возьмут снова, когда выйдет LEASE_MS
        this.logger.error(redact(`Не записан итог ${notice.id}: ${textOf(failure)}`)),
      );
    }
  }

  private async sendPush(notice: Notification, message: Message): Promise<void> {
    const now = this.clock.now();
    const { app, channelId } = NOTICES[message.type];
    const devices = await this.prisma.device.findMany({
      where: {
        userId: notice.userId ?? '',
        app,
        pushEnabled: true,
        session: { revokedAt: null, expiresAt: { gt: now } },
      },
    });
    if (devices.length === 0) return this.giveUp(notice, 'push отправлять некуда');
    const { title, body, data, categoryId, isSilent, until } = message;
    const results = await this.push.send(
      devices.map(({ pushToken }) => ({
        to: pushToken,
        title,
        body,
        data,
        ...(categoryId && { categoryId }),
        // на Android звук задаёт канал, поэтому для тихих он отдельный
        channelId: isSilent ? 'quiet' : channelId,
        priority: channelId === 'important' ? ('high' as const) : ('normal' as const),
        sound: isSilent ? null : ('default' as const),
        ...(isSilent && { interruptionLevel: 'passive' as const }),
        ttl: Math.max(60, Math.floor((until.getTime() - now.getTime()) / SECOND)),
      })),
    );
    const tickets = results.flatMap((one, i) => {
      const device = devices[i];
      return one.ok && device ? [{ id: one.id, deviceId: device.id }] : [];
    });
    await this.forget(devices.filter((_, i) => isGone(results[i])).map(({ id }) => id));
    if (tickets.length > 0)
      return this.finish(notice, {
        status: 'sent',
        sentAt: now,
        error: null,
        tickets,
        nextAttemptAt: new Date(now.getTime() + RECEIPT_AFTER_MS),
      });
    const errors = results.map((one) => (one.ok ? '' : one.error)).join(', ');
    if (results.every(isGone)) return this.giveUp(notice, errors);
    throw new Error(errors);
  }

  /** Expo принял push, но довёз ли его Google или Apple, видно только по квитанции. */
  async checkReceipts(): Promise<void> {
    const now = this.clock.now();
    const notices = await this.prisma.notification.findMany({
      where: {
        status: 'sent',
        nextAttemptAt: { lte: now },
        tickets: { not: Prisma.DbNull },
      },
      orderBy: { nextAttemptAt: 'asc' },
      take: RECEIPTS_BATCH,
    });
    if (notices.length === 0) return;
    const sent = notices.map((notice) => ({
      notice,
      tickets: ticketsSchema.parse(notice.tickets),
    }));
    const receipts = await this.push.receipts(
      sent.flatMap(({ tickets }) => tickets.map(({ id }) => id)),
    );
    for (const { notice, tickets } of sent) {
      const results = tickets.map(({ id }) => receipts.get(id));
      await this.forget(tickets.filter((_, i) => isGone(results[i])).map((one) => one.deviceId));
      const isOld = now.getTime() - (notice.sentAt ?? now).getTime() > RECEIPTS_LIVE_MS;
      if (results.some((one) => one?.ok))
        await this.finish(notice, { status: 'delivered', tickets: Prisma.DbNull });
      else if (results.every((one) => one !== undefined))
        await this.giveUp(notice, results.map((one) => (one.ok ? '' : one.error)).join(', '));
      else
        await this.finish(notice, {
          ...(isOld && { tickets: Prisma.DbNull }),
          nextAttemptAt: new Date(now.getTime() + RECEIPT_AFTER_MS),
        });
    }
  }

  private async retry(notice: Notification, error: unknown): Promise<void> {
    const reason = redact(textOf(error)).slice(0, 300);
    const pause = PAUSES_MS[notice.attempts - 1];
    this.logger.warn(`${notice.type} ${notice.id}, попытка ${notice.attempts}: ${reason}`);
    if (pause === undefined) return this.giveUp(notice, reason);
    await this.finish(notice, {
      error: reason,
      nextAttemptAt: new Date(this.clock.now().getTime() + pause),
    });
  }

  /** Больше не пробуем. Push не дошёл, а сообщение важное: отправляем SMS тому же человеку. */
  private async giveUp(notice: Notification, error: string): Promise<void> {
    const { id, type, channel, userId, language, params, createdAt, dedupeKey } = notice;
    const needsSms = channel === 'push' && isNotice(type) && NOTICES[type].hasSms;
    const user =
      needsSms && userId ? await this.prisma.user.findUnique({ where: { id: userId } }) : null;
    const key = dedupeKey.replace(/:push$/, ':sms');
    // SMS тому, кто поедет, уже записана отдельно
    const other = user?.phone
      ? await this.prisma.notification.findUnique({ where: { dedupeKey: key } })
      : null;
    const data = {
      type,
      channel: 'sms' as const,
      phone: user?.phone,
      language,
      params: params ?? {},
      createdAt,
      nextAttemptAt: this.clock.now(),
      dedupeKey: other ? `${key}:owner` : key,
    };
    await this.prisma.$transaction([
      this.prisma.notification.update({
        where: { id },
        data: { status: 'failed', error, tickets: Prisma.DbNull },
      }),
      ...(user?.phone && other?.phone !== user.phone
        ? [this.prisma.notification.createMany({ data: [data], skipDuplicates: true })]
        : []),
    ]);
  }

  private async finish({ id }: Notification, data: Prisma.NotificationUpdateInput): Promise<void> {
    await this.prisma.notification.update({ where: { id }, data });
  }

  private async forget(deviceIds: string[]): Promise<void> {
    if (deviceIds.length > 0)
      await this.prisma.device.deleteMany({ where: { id: { in: deviceIds } } });
  }
}

const isGone = (result: { ok: true } | { ok: false; isGone: boolean } | undefined) =>
  result !== undefined && !result.ok && result.isGone;
const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
