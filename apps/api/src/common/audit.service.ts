import { Injectable } from '@nestjs/common';
import type { AuditAction } from '@taxi/shared';
import { Prisma } from '../generated/prisma/client.js';
import { Clock } from './clock.js';

export interface AuditRecord {
  staffId: string;
  action: AuditAction;
  entity:
    | 'Staff'
    | 'Driver'
    | 'DriverDocument'
    | 'Question'
    | 'Attention'
    | 'NoShow'
    | 'Request'
    | 'Trip'
    | 'SosEvent'
    | 'Complaint'
    | 'CommissionRule'
    | 'LedgerEntry'
    | 'User'
    | 'City'
    | 'Route'
    | 'MeetingPlace';
  entityId: string;
  /** Без паролей, кодов и номеров документов: журнал читают и хранят дольше, чем их. */
  before?: Prisma.InputJsonObject;
  after?: Prisma.InputJsonObject;
  reason?: string | undefined;
}

/** Журнал действий сотрудников. Только дополняется. */
@Injectable()
export class AuditService {
  constructor(private readonly clock: Clock) {}

  /** В той же транзакции, что и само действие: одного без другого не бывает. */
  async write(tx: Prisma.TransactionClient, record: AuditRecord): Promise<void> {
    const { before, after, reason, ...rest } = record;
    await tx.auditLog.create({
      data: {
        ...rest,
        before: before ?? Prisma.DbNull,
        after: after ?? Prisma.DbNull,
        reason: reason ?? null,
        createdAt: this.clock.now(),
      },
    });
  }
}
