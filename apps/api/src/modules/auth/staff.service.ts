import { Injectable } from '@nestjs/common';
import type { CreateStaff, StaffAccess, StaffView, UpdateStaff } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { AuditService } from '../../common/audit.service.js';
import { Clock } from '../../common/clock.js';
import { LiveService, workerRoom } from '../../common/live.service.js';
import { hashPassword } from '../../common/password.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { lockStaff } from './staff-auth.service.js';
import { StaffSecrets } from './staff-secrets.js';
import { toStaffView } from './staff-sessions.service.js';

type Tx = Prisma.TransactionClient;

@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly secrets: StaffSecrets,
    private readonly audit: AuditService,
    private readonly live: LiveService,
  ) {}

  async list(): Promise<StaffView[]> {
    const all = await this.prisma.staff.findMany({
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return all.map(toStaffView);
  }

  async create(actorId: string, input: CreateStaff): Promise<StaffAccess> {
    const { temporaryPassword, passwordHash } = await this.temporary();
    return this.change(actorId, async (tx) => {
      const [staff] = await tx.staff.createManyAndReturn({
        data: [{ ...input, passwordHash, createdAt: this.clock.now() }],
        skipDuplicates: true,
      });
      if (!staff) throw new AppError('VALIDATION', { fields: [{ path: 'login', code: 'taken' }] });
      await this.audit.write(tx, {
        staffId: actorId,
        action: 'staff.create',
        entity: 'Staff',
        entityId: staff.id,
        after: { ...input },
      });
      return { staff: toStaffView(staff), temporaryPassword };
    });
  }

  /** STAFF-4: себя не выключить и роль с себя не снять, поэтому администратор всегда есть. */
  async update(actorId: string, id: string, input: UpdateStaff): Promise<StaffView> {
    const view = await this.change(actorId, async (tx) => {
      const old = await lockStaff(tx, id);
      if (id === actorId && (input.isActive === false || (input.role ?? old.role) !== old.role))
        throw new AppError('FORBIDDEN');
      const staff = await tx.staff.update({
        where: { id },
        data: {
          name: input.name ?? old.name,
          role: input.role ?? old.role,
          isActive: input.isActive ?? old.isActive,
        },
      });
      // иначе старый вход ожил бы, когда человека включат снова
      if (!staff.isActive) await this.revoke(tx, id);
      const shown = ({ name, role, isActive }: typeof staff) => ({ name, role, isActive });
      await this.audit.write(tx, {
        staffId: actorId,
        action: 'staff.update',
        entity: 'Staff',
        entityId: id,
        before: shown(old),
        after: shown(staff),
        reason: input.reason,
      });
      return toStaffView(staff);
    });
    if (!view.isActive) this.live.disconnect(workerRoom(id));
    return view;
  }

  /** STAFF-3: потерял телефон или забыл пароль. */
  async reset(actorId: string, id: string, reason: string): Promise<StaffAccess> {
    const fresh = await this.temporary();
    const access = await this.change(actorId, (tx) => this.resetIn(tx, actorId, id, fresh, reason));
    this.live.disconnect(workerRoom(id));
    return access;
  }

  /** Команда на сервере: единственный администратор сам себе в админке не поможет. */
  async resetByLogin(login: string): Promise<StaffAccess> {
    const fresh = await this.temporary();
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.staff.findUnique({ where: { login } });
      if (!found) throw new AppError('NOT_FOUND');
      return this.resetIn(tx, found.id, found.id, fresh, 'команда на сервере');
    });
  }

  private async resetIn(
    tx: Tx,
    actorId: string,
    id: string,
    { temporaryPassword, passwordHash }: Awaited<ReturnType<StaffService['temporary']>>,
    reason: string,
  ): Promise<StaffAccess> {
    await lockStaff(tx, id);
    const staff = await tx.staff.update({
      where: { id },
      data: {
        passwordHash,
        mustChangePassword: true,
        totpSecret: null,
        totpConfirmedAt: null,
        totpLastStep: null,
        failedAttempts: 0,
        lockedUntil: null,
      },
    });
    await this.revoke(tx, id);
    await this.audit.write(tx, {
      staffId: actorId,
      action: 'staff.reset',
      entity: 'Staff',
      entityId: id,
      reason,
    });
    return { staff: toStaffView(staff), temporaryPassword };
  }

  /**
   * Изменения сотрудников идут по очереди, и права проверяем ещё раз внутри: иначе два
   * администратора, выключив друг друга одновременно, оставили бы сервис без администратора.
   */
  private change<Result>(actorId: string, action: (tx: Tx) => Promise<Result>): Promise<Result> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('staff', 0))`;
      const actor = await tx.staff.findUnique({ where: { id: actorId } });
      if (!actor?.isActive || actor.role !== 'admin') throw new AppError('FORBIDDEN');
      return action(tx);
    });
  }

  private async temporary() {
    const temporaryPassword = this.secrets.newPassword();
    return { temporaryPassword, passwordHash: await hashPassword(temporaryPassword) };
  }

  private async revoke(tx: Tx, staffId: string): Promise<void> {
    await tx.staffSession.updateMany({
      where: { staffId, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
  }
}
