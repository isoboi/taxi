import { Controller, Get, Query } from '@nestjs/common';
import { auditActionSchema, type AuditPage, type AuditQuery, auditQuerySchema } from '@taxi/shared';
import { PrismaService } from '../../common/prisma.service.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { Roles } from '../auth/auth.guard.js';

@Controller('admin/audit')
export class AdminAuditController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Roles('admin')
  async list(
    @Query(new ZodValidationPipe(auditQuerySchema)) query: AuditQuery,
  ): Promise<AuditPage> {
    const { staffId, action, entity, entityId, from, to, cursor, limit } = query;
    const rows = await this.prisma.auditLog.findMany({
      where: {
        ...(staffId && { staffId }),
        ...(action && { action }),
        ...(entity && { entity }),
        ...(entityId && { entityId }),
        createdAt: { ...(from && { gte: from }), ...(to && { lt: to }) },
        ...(cursor && { id: { lt: BigInt(cursor) } }),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const shown = rows.slice(0, limit);
    const people = await this.prisma.staff.findMany({
      where: { id: { in: shown.map((row) => row.staffId) } },
      select: { id: true, name: true },
    });
    const names = new Map(people.map(({ id, name }) => [id, name]));
    const items = shown.map((row) => ({
      id: String(row.id),
      staff: { id: row.staffId, name: names.get(row.staffId) ?? '' },
      action: auditActionSchema.parse(row.action),
      entity: row.entity,
      entityId: row.entityId,
      before: row.before,
      after: row.after,
      reason: row.reason,
      createdAt: row.createdAt.toISOString(),
    }));
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }
}
