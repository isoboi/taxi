import { Controller, Get, Param, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { AppError } from '../../common/app-error.js';
import { PrismaService } from '../../common/prisma.service.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { FileStorage } from '../files/file-storage.js';

@Controller('admin/files')
export class AdminFilesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: FileStorage,
    private readonly audit: AuditService,
  ) {}

  @Get(':key')
  @Roles('moderator', 'admin')
  async view(
    @CurrentStaff() { staff }: AuthStaff,
    @Param('key', new ZodValidationPipe(z.uuid())) fileKey: string,
  ): Promise<StreamableFile> {
    const document = await this.prisma.driverDocument.findFirst({ where: { fileKey } });
    if (!document) throw new AppError('NOT_FOUND');
    const file = await this.storage.read(fileKey);
    // сначала запись, потом снимок: не записали, значит и не показали
    await this.audit.write(this.prisma, {
      staffId: staff.id,
      action: 'file.view',
      entity: 'DriverDocument',
      entityId: document.id,
      after: { driverId: document.driverId, type: document.type },
    });
    return new StreamableFile(file, { type: 'image/jpeg' });
  }
}
