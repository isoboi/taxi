import { createHash } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  type DriverView,
  type GroupNotices,
  MAX_PHOTO_BYTES,
  type SetGroupNotice,
  setGroupNoticeSchema,
  type UploadDocument,
  uploadDocumentSchema,
  type VehicleInput,
  vehicleSchema,
} from '@taxi/shared';
import { z } from 'zod';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { FileStorage } from '../files/file-storage.js';
import { toPhoto } from '../files/photo.js';
import { DriversService } from './drivers.service.js';

interface Upload {
  buffer: Buffer;
}

/** В памяти, а не на диске: незашифрованный снимок нигде не остаётся. */
const Photo = () =>
  UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_PHOTO_BYTES, files: 1, fields: 10 } }),
  );

/** Снимок паспорта не должен остаться в памяти телефона или прокси. */
const Private = () => Header('Cache-Control', 'private, no-store');

@Controller('driver')
export class DriversController {
  constructor(
    private readonly drivers: DriversService,
    private readonly storage: FileStorage,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('me')
  me(@CurrentUser() user: AuthUser): Promise<DriverView> {
    return this.drivers.me(user.id);
  }

  @Get('group-notices')
  groupNotices(@CurrentUser() user: AuthUser): Promise<GroupNotices> {
    return this.drivers.groupNotices(user.id);
  }

  @Put('group-notices/:routeId')
  setGroupNotice(
    @CurrentUser() user: AuthUser,
    @Param('routeId', new ZodValidationPipe(z.uuid().toLowerCase())) routeId: string,
    @Body(new ZodValidationPipe(setGroupNoticeSchema)) { isOn }: SetGroupNotice,
  ): Promise<GroupNotices> {
    return this.drivers.setGroupNotice(user.id, routeId, isOn);
  }

  @Post('documents')
  @HttpCode(200)
  @Photo()
  upload(
    @CurrentUser() user: AuthUser,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(uploadDocumentSchema)) body: UploadDocument,
    @UploadedFile() file: Upload | undefined,
  ): Promise<DriverView> {
    const operation = 'POST /driver/documents';
    return this.store({ key, user, operation, body }, file, (tx, fileKey) =>
      this.drivers.addDocument(tx, user.id, body, fileKey),
    );
  }

  @Get('documents/:id/file')
  @Private()
  async document(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
  ): Promise<StreamableFile> {
    return this.send(await this.drivers.documentKey(user.id, id));
  }

  @Put('vehicle')
  vehicle(
    @CurrentUser() user: AuthUser,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(vehicleSchema)) body: VehicleInput,
  ): Promise<DriverView> {
    const call = { key, actorId: user.id, operation: 'PUT /driver/vehicle', body };
    return this.idempotency.run(call, (tx) => this.drivers.setVehicle(tx, user.id, body));
  }

  @Get('qr')
  @Private()
  async qr(@CurrentUser() user: AuthUser): Promise<StreamableFile> {
    return this.send(await this.drivers.qrKey(user.id));
  }

  @Put('qr')
  @Photo()
  setQr(
    @CurrentUser() user: AuthUser,
    @OptionalIdempotencyKey() key: string | undefined,
    @UploadedFile() file: Upload | undefined,
  ): Promise<DriverView> {
    const operation = 'PUT /driver/qr';
    return this.store({ key, user, operation, body: null }, file, (tx, fileKey) =>
      this.drivers.setQr(tx, user.id, fileKey),
    );
  }

  @Delete('qr')
  async removeQr(
    @CurrentUser() user: AuthUser,
    @OptionalIdempotencyKey() key: string | undefined,
  ): Promise<DriverView> {
    const call = { key, actorId: user.id, operation: 'DELETE /driver/qr', body: null };
    let unused: string[] = [];
    const view = await this.idempotency.run(call, async (tx) => {
      const changed = await this.drivers.setQr(tx, user.id, null);
      unused = changed.unused;
      return changed.view;
    });
    await this.remove(unused);
    return view;
  }

  @Post('submit')
  @HttpCode(200)
  submit(
    @CurrentUser() user: AuthUser,
    @OptionalIdempotencyKey() key: string | undefined,
  ): Promise<DriverView> {
    const call = { key, actorId: user.id, operation: 'POST /driver/submit', body: null };
    return this.idempotency.run(call, (tx) => this.drivers.submit(tx, user.id));
  }

  /** Файл пишем до транзакции. Не сохранилось или это повтор: он лишний, удаляем. */
  private async store(
    call: { key: string | undefined; user: AuthUser; operation: string; body: unknown },
    file: Upload | undefined,
    action: (
      tx: Prisma.TransactionClient,
      fileKey: string,
    ) => Promise<{ view: DriverView; unused: string[] }>,
  ): Promise<DriverView> {
    const { key, user, operation } = call;
    const photo = await toPhoto(file?.buffer);
    const sha = createHash('sha256').update(photo).digest('hex');
    const fileKey = await this.storage.save(photo);
    let unused = [fileKey];
    try {
      const body = { fields: call.body, sha };
      let replaced: string[] | undefined;
      const view = await this.idempotency.run(
        { key, actorId: user.id, operation, body },
        async (tx) => {
          const changed = await action(tx, fileKey);
          replaced = changed.unused;
          return changed.view;
        },
      );
      if (replaced) unused = replaced;
      return view;
    } finally {
      await this.remove(unused);
    }
  }

  private async remove(keys: string[]): Promise<void> {
    await Promise.all(keys.map((key) => this.storage.remove(key)));
  }

  private async send(key: string): Promise<StreamableFile> {
    return new StreamableFile(await this.storage.read(key), { type: 'image/jpeg' });
  }
}
