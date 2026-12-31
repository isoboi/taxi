import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  type AdminCity,
  type AdminPlace,
  type AdminRoute,
  type AuditAction,
  type CreateCity,
  createCitySchema,
  type CreatePlace,
  createPlaceSchema,
  type CreateRoute,
  createRouteSchema,
  type UpdateCity,
  updateCitySchema,
  type UpdatePlace,
  updatePlaceSchema,
  type UpdateRoute,
  updateRouteSchema,
} from '@taxi/shared';
import { z } from 'zod';
import { type AuditRecord, AuditService } from '../../common/audit.service.js';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { CatalogAdminService } from '../catalog/catalog-admin.service.js';

const idParam = new ZodValidationPipe(z.uuid().toLowerCase());

interface Change<Result> {
  result: Result;
  record: Omit<AuditRecord, 'staffId' | 'action' | 'entity'>;
}

/** Города, маршруты с ценами и места встречи. Смотрят все, меняет главный администратор. */
@Controller('admin')
export class AdminCatalogController {
  constructor(
    private readonly catalog: CatalogAdminService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get('cities')
  @Roles('dispatcher', 'moderator', 'admin')
  cities(): Promise<AdminCity[]> {
    return this.catalog.cities();
  }

  @Post('cities')
  @HttpCode(200)
  @Roles('admin')
  createCity(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(createCitySchema)) body: CreateCity,
  ): Promise<AdminCity> {
    const call = { key, actorId: staff.id, operation: 'POST /admin/cities', body };
    return this.change(call, 'city.create', 'City', async (tx) => {
      const result = await this.catalog.createCity(tx, body);
      return { result, record: { entityId: result.id, after: { ...result } } };
    });
  }

  @Patch('cities/:id')
  @Roles('admin')
  updateCity(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
    @Body(new ZodValidationPipe(updateCitySchema)) body: UpdateCity,
  ): Promise<AdminCity> {
    const call = { key, actorId: staff.id, operation: `PATCH /admin/cities/${id}`, body };
    return this.change(call, 'city.update', 'City', async (tx) => {
      const { before, after } = await this.catalog.updateCity(tx, id, body);
      const record = { before: { ...before }, after: { ...after }, reason: body.reason };
      return { result: after, record: { entityId: id, ...record } };
    });
  }

  @Get('routes')
  @Roles('dispatcher', 'moderator', 'admin')
  routes(): Promise<AdminRoute[]> {
    return this.catalog.routes();
  }

  @Post('routes')
  @HttpCode(200)
  @Roles('admin')
  createRoute(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(createRouteSchema)) body: CreateRoute,
  ): Promise<AdminRoute> {
    const call = { key, actorId: staff.id, operation: 'POST /admin/routes', body };
    return this.change(call, 'route.create', 'Route', async (tx) => {
      const result = await this.catalog.createRoute(tx, body);
      return { result, record: { entityId: result.id, after: forAudit(result) } };
    });
  }

  @Patch('routes/:id')
  @Roles('admin')
  updateRoute(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
    @Body(new ZodValidationPipe(updateRouteSchema)) body: UpdateRoute,
  ): Promise<AdminRoute> {
    const call = { key, actorId: staff.id, operation: `PATCH /admin/routes/${id}`, body };
    return this.change(call, 'route.update', 'Route', async (tx) => {
      const { before, after } = await this.catalog.updateRoute(tx, id, body);
      const record = { before: forAudit(before), after: forAudit(after), reason: body.reason };
      return { result: after, record: { entityId: id, ...record } };
    });
  }

  @Get('meeting-places')
  @Roles('dispatcher', 'moderator', 'admin')
  places(): Promise<AdminPlace[]> {
    return this.catalog.places();
  }

  @Post('meeting-places')
  @HttpCode(200)
  @Roles('admin')
  createPlace(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(createPlaceSchema)) body: CreatePlace,
  ): Promise<AdminPlace> {
    const call = { key, actorId: staff.id, operation: 'POST /admin/meeting-places', body };
    return this.change(call, 'place.create', 'MeetingPlace', async (tx) => {
      const { old, place } = await this.catalog.createPlace(tx, body);
      const record = { before: { currentPlaceId: old }, after: { ...place } };
      return { result: place, record: { entityId: place.id, ...record } };
    });
  }

  @Patch('meeting-places/:id')
  @Roles('admin')
  renamePlace(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
    @Body(new ZodValidationPipe(updatePlaceSchema)) body: UpdatePlace,
  ): Promise<AdminPlace> {
    const operation = `PATCH /admin/meeting-places/${id}`;
    const call = { key, actorId: staff.id, operation, body };
    return this.change(call, 'place.update', 'MeetingPlace', async (tx) => {
      const { before, after } = await this.catalog.renamePlace(tx, id, body);
      const record = { before: { name: before.name }, after: { name: after.name } };
      return { result: after, record: { entityId: id, ...record } };
    });
  }

  /** Изменение и запись о нём в одной транзакции. Повтор с тем же ключом не пишет второй раз. */
  private change<Result>(
    call: Parameters<IdempotencyService['run']>[0],
    action: AuditAction,
    entity: AuditRecord['entity'],
    work: (tx: Prisma.TransactionClient) => Promise<Change<Result>>,
  ): Promise<Result> {
    return this.idempotency.run(call, async (tx) => {
      const { result, record } = await work(tx);
      await this.audit.write(tx, { staffId: call.actorId, action, entity, ...record });
      return result;
    });
  }
}

/** Линия дороги это тысячи знаков, в журнале важно только, есть ли она. */
const forAudit = ({ polyline, ...route }: AdminRoute) => ({ ...route, hasPolyline: !!polyline });
