import { Injectable } from '@nestjs/common';
import { messages } from '@taxi/i18n';
import type { StaffLogin, StaffPassword, StaffSessionView, TotpSetup } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { AuditService } from '../../common/audit.service.js';
import { Clock } from '../../common/clock.js';
import { IpLimitService } from '../../common/ip-limit.service.js';
import { LiveService, workerRoom } from '../../common/live.service.js';
import { hashPassword, verifyPassword } from '../../common/password.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Staff } from '../../generated/prisma/client.js';
import { SettingsService } from '../settings/settings.service.js';
import { StaffSecrets } from './staff-secrets.js';
import { type AuthStaff, nextStep, toStaffView } from './staff-sessions.service.js';
import { matchTotp, toBase32, totpUri } from './totp.js';

type Tx = Prisma.TransactionClient;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Между паролем и кодом. С запасом: в первый раз ещё ставят приложение с кодами. */
const UNFINISHED_LOGIN = 30 * MINUTE;

export interface LoginResult {
  view: StaffSessionView;
  /** Уходит только в cookie. */
  token: string;
  expiresAt: Date;
}

export async function lockStaff(tx: Tx, id: string): Promise<Staff> {
  await tx.$queryRaw`SELECT id FROM "Staff" WHERE id = ${id}::uuid FOR UPDATE`;
  const staff = await tx.staff.findUnique({ where: { id } });
  if (!staff) throw new AppError('NOT_FOUND');
  return staff;
}

@Injectable()
export class StaffAuthService {
  /** Незнакомый логин проверяем так же долго, как настоящий: время ответа его не выдаёт. */
  private readonly nobody = hashPassword('');

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly secrets: StaffSecrets,
    private readonly ipLimit: IpLimitService,
    private readonly audit: AuditService,
    private readonly live: LiveService,
  ) {}

  async login({ login, password }: StaffLogin, ip: string): Promise<LoginResult> {
    const { staff_login_ip_per_hour } = await this.settings.load();
    await this.ipLimit.hit('staff', ip, staff_login_ip_per_hour, HOUR / 1000);

    const found = await this.prisma.staff.findUnique({ where: { login } });
    if (!found?.isActive) {
      await verifyPassword(password, await this.nobody);
      throw new AppError('LOGIN_INVALID');
    }
    await this.attempt(found.id, () => verifyPassword(password, found.passwordHash));

    const token = this.secrets.newToken();
    return this.prisma.$transaction(async (tx) => {
      const staff = await lockStaff(tx, found.id);
      // пока считали хеш, сотрудника выключили или сбросили ему пароль
      if (!staff.isActive || staff.passwordHash !== found.passwordHash)
        throw new AppError('LOGIN_INVALID');
      const now = this.clock.now();
      await tx.staffSession.deleteMany({ where: { staffId: staff.id, expiresAt: { lte: now } } });
      const expiresAt = new Date(now.getTime() + UNFINISHED_LOGIN);
      await tx.staffSession.create({
        data: {
          staffId: staff.id,
          tokenHash: this.secrets.hashToken(token),
          expiresAt,
          createdAt: now,
        },
      });
      return { token, expiresAt, view: toSessionView(staff, null, expiresAt) };
    });
  }

  /** STAFF-2: первый вход и смена по желанию. */
  async changePassword(
    { staff: { id, passwordHash }, sessionId, next, expiresAt }: AuthStaff,
    { password, newPassword }: StaffPassword,
  ): Promise<StaffSessionView> {
    // одного пароля мало, чтобы сменить пароль: у кого код подключён, сначала вводит код
    if (next !== null && next !== 'password') throw new AppError('FORBIDDEN');
    await this.attempt(id, () => verifyPassword(password, passwordHash));
    if (password === newPassword)
      throw new AppError('VALIDATION', { fields: [{ path: 'newPassword', code: 'same' }] });

    const fresh = await hashPassword(newPassword);
    const view = await this.prisma.$transaction(async (tx) => {
      const before = await lockStaff(tx, id);
      if (before.passwordHash !== passwordHash) throw new AppError('UNAUTHORIZED');
      const staff = await tx.staff.update({
        where: { id },
        data: { passwordHash: fresh, mustChangePassword: false },
      });
      await tx.staffSession.updateMany({
        where: { staffId: id, revokedAt: null, id: { not: sessionId } },
        data: { revokedAt: this.clock.now() },
      });
      await this.audit.write(tx, own(id, 'auth.password'));
      return toSessionView(staff, next === null ? this.clock.now() : null, expiresAt);
    });
    // этот вход остался, он подключится снова сам
    this.live.disconnect(workerRoom(id));
    return view;
  }

  /** Каждый раз новый секрет: подойдёт только последний показанный QR. */
  async setupTotp({ staff: { id, login }, next }: AuthStaff): Promise<TotpSetup> {
    if (next !== 'totp_setup') throw new AppError('FORBIDDEN');
    const secret = this.secrets.newTotp();
    const { count } = await this.prisma.staff.updateMany({
      where: { id, totpConfirmedAt: null },
      data: { totpSecret: this.secrets.encrypt(secret, id) },
    });
    if (count === 0) throw new AppError('FORBIDDEN');
    return { secret: toBase32(secret), uri: totpUri(secret, login, messages.ru.app.name) };
  }

  /** Последний шаг: и подключение кода, и обычный вход. */
  async confirmTotp({ staff, sessionId, next }: AuthStaff, code: string): Promise<LoginResult> {
    const { id, totpSecret } = staff;
    if ((next !== 'totp' && next !== 'totp_setup') || !totpSecret) throw new AppError('FORBIDDEN');
    const secret = this.secrets.decrypt(totpSecret, id);
    let step = 0;
    await this.attempt(id, async () => {
      const matched = matchTotp(secret, code, this.clock.now());
      if (matched === null) return false;
      step = matched;
      // код могли подсмотреть: второй раз тот же не принимаем
      const { count } = await this.prisma.staff.updateMany({
        where: { id, totpSecret, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
        data: { totpLastStep: step },
      });
      return count > 0;
    });

    const { staff_session_hours } = await this.settings.load();
    const token = this.secrets.newToken();
    return this.prisma.$transaction(async (tx) => {
      const locked = await lockStaff(tx, id);
      // вход сбросили, пока человек вводил код
      if (!locked.isActive || locked.totpSecret !== totpSecret) throw new AppError('UNAUTHORIZED');
      const now = this.clock.now();
      const expiresAt = new Date(now.getTime() + staff_session_hours * HOUR);
      // новый токен: прежний давал только половину входа
      const { count } = await tx.staffSession.updateMany({
        where: { id: sessionId, revokedAt: null, verifiedAt: null },
        data: { tokenHash: this.secrets.hashToken(token), verifiedAt: now, expiresAt },
      });
      if (count === 0) throw new AppError('UNAUTHORIZED');
      const updated = await tx.staff.update({
        where: { id },
        data: {
          totpConfirmedAt: locked.totpConfirmedAt ?? now,
          // ошибки забываем только здесь: иначе знающий пароль подбирал бы код без конца
          failedAttempts: 0,
          lockedUntil: null,
        },
      });
      await this.audit.write(tx, own(id, 'auth.login'));
      return { token, expiresAt, view: toSessionView(updated, now, expiresAt) };
    });
  }

  /** Повторный выход не ошибка. */
  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    const closed = await this.prisma.staffSession.updateManyAndReturn({
      where: { tokenHash: this.secrets.hashToken(token), revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
    for (const { staffId } of closed) this.live.disconnect(workerRoom(staffId));
  }

  /**
   * STAFF-1. Попытку списываем до проверки: много запросов сразу не дадут лишних.
   * Верная возвращает только себя, прошлые ошибки остаются.
   */
  private async attempt(id: string, isRight: () => Promise<boolean>): Promise<void> {
    const { staff_login_attempts: limit, staff_lock_min } = await this.settings.load();
    const lockedUntil = await this.prisma.$transaction(async (tx) => {
      const staff = await lockStaff(tx, id);
      const now = this.clock.now();
      if (staff.lockedUntil && staff.lockedUntil > now) throw this.paused(staff.lockedUntil);
      const failedAttempts = (staff.lockedUntil ? 0 : staff.failedAttempts) + 1;
      const until =
        failedAttempts >= limit ? new Date(now.getTime() + staff_lock_min * MINUTE) : null;
      await tx.staff.update({ where: { id }, data: { failedAttempts, lockedUntil: until } });
      return until;
    });
    if (await isRight()) {
      await this.prisma.staff.updateMany({
        where: { id, failedAttempts: { gt: 0 } },
        data: { failedAttempts: { decrement: 1 }, lockedUntil: null },
      });
      return;
    }
    if (!lockedUntil) throw new AppError('LOGIN_INVALID');
    await this.audit.write(this.prisma, own(id, 'auth.locked'));
    throw this.paused(lockedUntil);
  }

  private paused(until: Date): AppError {
    const left = until.getTime() - this.clock.now().getTime();
    return new AppError('RATE_LIMITED', { retryAfterSec: Math.ceil(left / 1000) });
  }
}

const own = (id: string, action: 'auth.login' | 'auth.locked' | 'auth.password') =>
  ({ staffId: id, action, entity: 'Staff', entityId: id }) as const;

export const toSessionView = (
  staff: Staff,
  verifiedAt: Date | null,
  expiresAt: Date,
): StaffSessionView => ({
  staff: toStaffView(staff),
  next: nextStep(staff, verifiedAt),
  expiresAt: expiresAt.toISOString(),
});
