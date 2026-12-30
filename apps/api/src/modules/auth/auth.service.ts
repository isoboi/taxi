import { randomInt, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type {
  RequestCode,
  RequestCodeResult,
  Settings,
  Tokens,
  VerifyCode,
  VerifyCodeResult,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { IpLimitService } from '../../common/ip-limit.service.js';
import { LiveService, sessionRoom, userRoom } from '../../common/live.service.js';
import { PrismaService } from '../../common/prisma.service.js';
import { redact } from '../../common/redact.js';
import type { Session } from '../../generated/prisma/client.js';
import { SettingsService } from '../settings/settings.service.js';
import { toProfile } from '../users/profile.js';
import { OtpSender } from './otp-sender.js';
import { TokensService } from './tokens.service.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly tokens: TokensService,
    private readonly sender: OtpSender,
    private readonly ipLimit: IpLimitService,
    private readonly live: LiveService,
  ) {}

  /** REG-2. Ответ одинаковый для нового и знакомого номера: чужую регистрацию не выдаём. */
  async requestCode(input: RequestCode, ip: string): Promise<RequestCodeResult> {
    const { phone, channel } = input;
    const settings = await this.settings.load();
    await this.ipLimit.hit('otp', ip, settings.otp_ip_per_hour, HOUR / SECOND);

    const id = randomUUID();
    const code = String(randomInt(10_000)).padStart(4, '0');
    const expiresAt = await this.prisma.$transaction(async (tx) => {
      // два запроса на один номер идут по очереди, иначе оба прошли бы лимит
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`otp:${phone}`}, 0))`;
      const now = this.clock.now();
      const recent = await tx.otpCode.findMany({
        where: { phone, createdAt: { gt: new Date(now.getTime() - HOUR) } },
        orderBy: { createdAt: 'desc' },
        take: settings.otp_phone_per_hour,
      });
      const [last] = recent;
      // usedAt есть и у кода, который не удалось отправить: тогда минуту не ждём
      if (last && !last.usedAt)
        failUntil(last.createdAt.getTime() + settings.otp_resend_sec * SECOND, now);
      const oldest = recent[settings.otp_phone_per_hour - 1];
      if (oldest) failUntil(oldest.createdAt.getTime() + HOUR, now);

      await tx.otpCode.updateMany({ where: { phone, usedAt: null }, data: { usedAt: now } });
      const created = await tx.otpCode.create({
        data: {
          id,
          phone,
          channel,
          codeHash: this.tokens.hashCode(id, code),
          expiresAt: new Date(now.getTime() + settings.otp_ttl_min * MINUTE),
          createdAt: now,
        },
      });
      return created.expiresAt;
    });

    try {
      await this.sender.send(input, code, settings.otp_ttl_min * 60, id);
    } catch (error) {
      this.logger.error(
        redact(`Код не отправлен: ${error instanceof Error ? error.message : String(error)}`),
      );
      await this.prisma.otpCode.update({ where: { id }, data: { usedAt: this.clock.now() } });
      throw new AppError('OTP_NOT_SENT');
    }
    return { expiresAt: expiresAt.toISOString(), resendAfterSec: settings.otp_resend_sec };
  }

  async verifyCode(input: VerifyCode): Promise<VerifyCodeResult> {
    const { phone, code, name, language, app } = input;
    const settings = await this.settings.load();
    const now = this.clock.now();

    const otp = await this.prisma.otpCode.findFirst({
      where: { phone, usedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    if (!otp) throw new AppError('OTP_EXPIRED');

    // попытку списываем до сравнения и вне общей транзакции: отказ не должен её вернуть
    const [tried] = await this.prisma.otpCode.updateManyAndReturn({
      where: { id: otp.id, usedAt: null, attempts: { lt: settings.otp_attempts } },
      data: { attempts: { increment: 1 } },
      select: { attempts: true },
    });
    if (!tried) throw new AppError('OTP_EXPIRED');
    if (!this.tokens.isSameHash(this.tokens.hashCode(otp.id, code), otp.codeHash))
      throw new AppError('OTP_INVALID', {
        attemptsLeft: settings.otp_attempts - tried.attempts,
      });

    const known = await this.prisma.user.findUnique({ where: { phone } });
    if (!known && !name) {
      // код верный, не хватает имени: человек пришлёт его с тем же кодом
      await this.prisma.otpCode.update({
        where: { id: otp.id },
        data: { attempts: { decrement: 1 } },
      });
      throw new AppError('VALIDATION', { fields: [{ path: 'name', code: 'required' }] });
    }

    const { user, session, refresh } = await this.prisma.$transaction(async (tx) => {
      const used = await tx.otpCode.updateMany({
        where: { id: otp.id, usedAt: null },
        data: { usedAt: now },
      });
      // тот же код уже принял другой запрос
      if (used.count === 0) throw new AppError('OTP_EXPIRED');
      // REG-1, REG-4: у знакомого номера имя и язык из профиля, аккаунт общий для приложений
      const user = known ?? (await tx.user.create({ data: { phone, name: name ?? '', language } }));
      const sessionId = randomUUID();
      const refresh = this.tokens.firstRefresh(sessionId);
      const session = await tx.session.create({
        data: {
          id: sessionId,
          userId: user.id,
          app,
          refreshHash: this.tokens.hashRefresh(refresh),
          expiresAt: new Date(now.getTime() + settings.refresh_ttl_days * DAY),
        },
      });
      return { user, session, refresh };
    });
    const access = await this.access(session, settings);
    return { access, refresh, user: toProfile(user), isNew: !known };
  }

  async refresh(token: string): Promise<Tokens> {
    const id = this.tokens.sessionIdOf(token);
    if (!id) throw new AppError('UNAUTHORIZED');
    const settings = await this.settings.load();
    const hash = this.tokens.hashRefresh(token);
    const next = this.tokens.nextRefresh(token);

    let stolenFrom: string | undefined;
    const session = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Session" WHERE id = ${id}::uuid FOR UPDATE`;
      const now = this.clock.now();
      const found = await tx.session.findFirst({
        where: { id, revokedAt: null, expiresAt: { gt: now }, user: { deletedAt: null } },
      });
      if (!found) return null;

      if (this.tokens.isSameHash(hash, found.refreshHash))
        return tx.session.update({
          where: { id },
          data: {
            refreshHash: this.tokens.hashRefresh(next),
            prevRefreshHash: hash,
            rotatedAt: now,
            expiresAt: new Date(now.getTime() + settings.refresh_ttl_days * DAY),
          },
        });

      // ответ мог потеряться по дороге: недолго отдаём на прежний токен тот же новый
      const graceUntil = (found.rotatedAt?.getTime() ?? 0) + settings.refresh_grace_sec * SECOND;
      if (hash === found.prevRefreshHash && now.getTime() < graceUntil) return found;

      // старый токен у кого-то ещё: закрываем все входы человека (docs/12, раздел 4)
      await tx.session.updateMany({
        where: { userId: found.userId, revokedAt: null },
        data: { revokedAt: now },
      });
      stolenFrom = found.userId;
      this.logger.warn(`Повторный refresh, закрыты все входы пользователя ${found.userId}`);
      return null;
    });
    if (stolenFrom) this.live.disconnect(userRoom(stolenFrom));
    if (!session) throw new AppError('UNAUTHORIZED');
    return { access: await this.access(session, settings), refresh: next };
  }

  /** Повторный выход не ошибка: телефону важно только, что входа больше нет. */
  async logout(token: string): Promise<void> {
    const id = this.tokens.sessionIdOf(token);
    if (!id) return;
    const hash = this.tokens.hashRefresh(token);
    const { count } = await this.prisma.session.updateMany({
      where: { id, revokedAt: null, OR: [{ refreshHash: hash }, { prevRefreshHash: hash }] },
      data: { revokedAt: this.clock.now() },
    });
    if (count === 0) return;
    // на этом телефоне может войти другой человек: чужих уведомлений он видеть не должен
    await this.prisma.device.deleteMany({ where: { sessionId: id } });
    this.live.disconnect(sessionRoom(id));
  }

  private access({ id, userId }: Session, settings: Settings): Promise<string> {
    return this.tokens.signAccess({ userId, sessionId: id }, settings.access_ttl_min);
  }
}

function failUntil(until: number, now: Date): void {
  const left = until - now.getTime();
  if (left > 0) throw new AppError('RATE_LIMITED', { retryAfterSec: Math.ceil(left / SECOND) });
}
