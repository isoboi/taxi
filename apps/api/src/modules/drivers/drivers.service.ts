import { Injectable } from '@nestjs/common';
import {
  type AdminDriver,
  type AdminDriversPage,
  type AdminDriversQuery,
  type GroupNotices,
  DOCUMENT_TYPES,
  type DocumentType,
  type DriverDecision,
  type DriverView,
  plateSchema,
  serviceDay,
  type UploadDocument,
  VEHICLE_DOCUMENTS,
  type VehicleInput,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { lockDriver, lockUser } from '../../common/locks.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import {
  adminInclude,
  blockedUntil,
  closedBy,
  driverInclude,
  type DriverRow,
  emptyDriverView,
  isValidOn,
  isVehicleType,
  isWaiting,
  latest,
  latestAll,
  problemOf,
  toAdminCard,
  toAdminDriver,
  toDriverView,
} from './driver-view.js';

type Tx = Prisma.TransactionClient;
/** Ответ и файлы, которые после сохранения больше не нужны. */
interface Changed {
  view: DriverView;
  unused: string[];
}

/** То же, что isWaiting, но для поиска в базе. */
const WAITING = {
  OR: [
    { status: 'pending' },
    {
      status: 'approved',
      documents: {
        some: { status: 'pending', OR: [{ vehicleId: null }, { vehicle: { isActive: true } }] },
      },
    },
  ],
} satisfies Prisma.DriverWhereInput;

@Injectable()
export class DriversService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
  ) {}

  async me(userId: string): Promise<DriverView> {
    const driver = await this.find(this.prisma, userId);
    return driver ? toDriverView(driver, this.clock.now()) : emptyDriverView();
  }

  /** Свой снимок. Чужой не отличается от несуществующего. */
  async documentKey(userId: string, id: string): Promise<string> {
    const found = await this.prisma.driverDocument.findFirst({
      where: { id, driver: { userId } },
    });
    if (!found) throw new AppError('NOT_FOUND');
    return found.fileKey;
  }

  async qrKey(userId: string): Promise<string> {
    const driver = await this.prisma.driver.findUnique({ where: { userId } });
    if (!driver?.qrFileKey) throw new AppError('NOT_FOUND');
    return driver.qrFileKey;
  }

  async addDocument(
    tx: Tx,
    userId: string,
    input: UploadDocument,
    fileKey: string,
  ): Promise<Changed> {
    const driver = await this.lock(tx, userId);
    requireEditable(driver);
    const now = this.clock.now();
    const { type } = input;
    const { number, expiresAt } = 'expiresAt' in input ? input : {};
    if (expiresAt && expiresAt < serviceDay(now)) throw invalid('expiresAt', 'expired');

    // снимок, который модератор ещё не смотрел, никому не нужен. Проверенные остаются
    const unseen = driver.documents.filter(
      (one) => one.type === type && (one.status === 'draft' || one.status === 'pending'),
    );
    await tx.driverDocument.deleteMany({ where: { id: { in: unseen.map(({ id }) => id) } } });
    await tx.driverDocument.create({
      data: {
        driverId: driver.id,
        type,
        fileKey,
        number,
        ...(expiresAt && { expiresAt: new Date(expiresAt) }),
        ...(isVehicleType(type) && { vehicleId: driver.vehicles[0]?.id }),
        // DOC-2: одобренный водитель меняет один документ, он сразу идёт на проверку
        status: driver.status === 'approved' ? 'pending' : 'draft',
        createdAt: now,
      },
    });
    return { view: await this.view(tx, driver.id), unused: unseen.map((one) => one.fileKey) };
  }

  /** DOC-4: другая машина у одобренного водителя снова проходит проверку. */
  async setVehicle(tx: Tx, userId: string, input: VehicleInput): Promise<DriverView> {
    const driver = await this.lock(tx, userId);
    requireEditable(driver);
    const [current] = driver.vehicles;
    const { plate, model, color } = input;
    if (current?.plate === plate && current.model === model && current.color === color)
      return toDriverView(driver, this.clock.now());

    const known = await tx.vehicle.findUnique({ where: { plate } });
    if (known && known.driverId !== driver.id) throw invalid('plate', 'taken');
    // на прежней машине могли ездить: её строку не переписываем, она нужна в истории поездок
    const isSameRow =
      current !== undefined &&
      (current.plate === plate || (!known && !(await this.wasUsed(tx, current.id))));
    if (isSameRow) await tx.vehicle.update({ where: { id: current.id }, data: input });
    else {
      await tx.vehicle.updateMany({
        where: { driverId: driver.id, isActive: true },
        data: { isActive: false },
      });
      if (known)
        await tx.vehicle.update({ where: { id: known.id }, data: { ...input, isActive: true } });
      else await this.createVehicle(tx, driver.id, input);
    }
    if (driver.status === 'approved')
      await tx.driver.update({ where: { id: driver.id }, data: { status: 'draft' } });
    return this.view(tx, driver.id);
  }

  async setQr(tx: Tx, userId: string, qrFileKey: string | null): Promise<Changed> {
    const driver = await this.lock(tx, userId);
    await tx.driver.update({ where: { id: driver.id }, data: { qrFileKey } });
    return {
      view: await this.view(tx, driver.id),
      unused: driver.qrFileKey ? [driver.qrFileKey] : [],
    };
  }

  /** На проверку уходит всё сразу: шесть документов и машина. */
  async submit(tx: Tx, userId: string): Promise<DriverView> {
    const driver = await this.lock(tx, userId);
    const now = this.clock.now();
    // ответ на первое нажатие мог потеряться
    if (driver.status === 'pending' || driver.status === 'approved')
      return toDriverView(driver, now);
    requireEditable(driver);

    const [vehicle] = driver.vehicles;
    const fields = DOCUMENT_TYPES.flatMap((type) => {
      const code = problemOf(driver, type, now);
      return code ? [{ path: `documents.${type}`, code }] : [];
    });
    if (!vehicle) fields.push({ path: 'vehicle', code: 'missing' });
    if (!vehicle || fields.length > 0) throw new AppError('VALIDATION', { fields });

    const drafts = latestAll(driver).filter(({ status }) => status === 'draft');
    await tx.driverDocument.updateMany({
      where: { id: { in: drafts.map(({ id }) => id) } },
      data: { status: 'pending' },
    });
    // снимали раньше, чем указали машину
    await tx.driverDocument.updateMany({
      where: { driverId: driver.id, vehicleId: null, type: { in: [...VEHICLE_DOCUMENTS] } },
      data: { vehicleId: vehicle.id },
    });
    await tx.driver.update({
      where: { id: driver.id },
      data: { status: 'pending', statusReason: null },
    });
    return this.view(tx, driver.id);
  }

  /**
   * Ответ модератора. Права и журнал проверяет и пишет контроллер админки (T-102).
   * У одобренного водителя так же проверяется один новый документ (DOC-2).
   */
  async decide(
    tx: Tx,
    driverId: string,
    staffId: string,
    decision: DriverDecision,
  ): Promise<DriverView> {
    const driver = await this.lockById(tx, driverId);
    const now = this.clock.now();
    const shown = latestAll(driver);
    const isSame =
      driver.vehicles[0]?.plate === decision.plate &&
      shown.length === new Set(decision.documents).size &&
      shown.every(({ id }) => decision.documents.includes(id));
    const waiting = shown.filter(({ status }) => status === 'pending');
    if (!isSame || !isWaiting(driver)) throw new AppError('DOCUMENTS_CHANGED');

    const reviewed = { reviewedBy: staffId, reviewedAt: now };
    const mark = (types: DocumentType[], data: Prisma.DriverDocumentUpdateManyMutationInput) =>
      tx.driverDocument.updateMany({
        where: { id: { in: shown.flatMap((one) => (types.includes(one.type) ? one.id : [])) } },
        data: { ...reviewed, ...data },
      });
    const types = waiting.map(({ type }) => type);

    switch (decision.decision) {
      case 'approve': {
        // DOC-1: пока документ ждал ответа, его срок мог выйти
        const expired = types.filter((type) => problemOf(driver, type, now));
        if (driver.status === 'pending')
          expired.push(
            ...DOCUMENT_TYPES.filter(
              (type) => !types.includes(type) && problemOf(driver, type, now),
            ),
          );
        if (expired.length > 0)
          throw new AppError('VALIDATION', {
            fields: expired.map((type) => ({ path: `documents.${type}`, code: 'expired' })),
          });
        await mark(types, { status: 'approved', reason: null });
        await tx.driver.update({
          where: { id: driverId },
          // «новый водитель» в комиссии считается с первого одобрения
          data: { status: 'approved', statusReason: null, approvedAt: driver.approvedAt ?? now },
        });
        break;
      }
      case 'needs_photo': {
        for (const { type, reason } of decision.retake) {
          const one = latest(driver, type);
          // у одобренного принятый раньше документ так не отобрать: это решает отказ
          if (driver.status === 'approved' && one?.status !== 'pending')
            throw invalid('retake', 'not_pending');
          await mark([type], { status: 'needs_photo', reason });
        }
        const retaken = decision.retake.map(({ type }) => type);
        const rest = types.filter((type) => !retaken.includes(type));
        // остальные снимки хороши: второй раз их не переснимать и не проверять
        await mark(
          rest.filter((type) => !problemOf(driver, type, now)),
          { status: 'approved', reason: null },
        );
        if (driver.status === 'pending')
          await tx.driver.update({
            where: { id: driverId },
            data: { status: 'needs_photo', statusReason: null },
          });
        break;
      }
      case 'reject': {
        const { reason } = decision;
        await mark(types, { status: 'rejected', reason });
        await tx.driver.update({
          where: { id: driverId },
          data: { status: 'rejected', statusReason: reason },
        });
      }
    }
    const { user } = await tx.driver.findUniqueOrThrow({
      where: { id: driverId },
      include: { user: true },
    });
    await this.notifications.documentResult(tx, {
      driverId,
      userId: user.id,
      language: user.language,
      decision: decision.decision,
      at: now,
    });
    return this.view(tx, driverId);
  }

  /** DOC-5: после отказа подать документы снова можно только с разрешения диспетчера. */
  async reopen(tx: Tx, driverId: string): Promise<DriverView> {
    const driver = await this.lockById(tx, driverId);
    if (driver.status !== 'rejected') throw new AppError('DOCUMENTS_CHANGED');
    await tx.driver.update({
      where: { id: driverId },
      data: { status: 'draft', statusReason: null },
    });
    return this.view(tx, driverId);
  }

  /**
   * DRV-1, DOC-1, CANC-8: допуск к новым поездкам. Вызывать в транзакции после lockDriver:
   * иначе водителя могли бы заблокировать, пока он берёт группу. day: день поездки (DOC-7).
   */
  async requireOpen(tx: Tx, userId: string, day?: string): Promise<DriverRow> {
    const driver = await this.find(tx, userId);
    if (!driver) throw new AppError('DRIVER_NOT_APPROVED');
    const now = this.clock.now();
    const code = closedBy(driver, now);
    if (code === 'DRIVER_BLOCKED') throw new AppError(code, { until: blockedUntil(driver, now) });
    if (code) throw new AppError(code);
    if (day && !isValidOn(driver, day)) throw new AppError('DOCUMENT_EXPIRED', { date: day });
    return driver;
  }

  /** DRV-18. Анкеты ещё нет: выключать нечего. */
  async groupNotices(userId: string): Promise<GroupNotices> {
    const rows = await this.prisma.driverRouteMute.findMany({ where: { driver: { userId } } });
    return { mutedRouteIds: rows.map(({ routeId }) => routeId) };
  }

  async setGroupNotice(userId: string, routeId: string, isOn: boolean): Promise<GroupNotices> {
    const driver = await this.prisma.driver.findUnique({ where: { userId } });
    if (!driver) throw new AppError('DRIVER_NOT_APPROVED');
    const mute = { driverId: driver.id, routeId };
    if (isOn) await this.prisma.driverRouteMute.deleteMany({ where: mute });
    else {
      if (!(await this.prisma.route.findUnique({ where: { id: routeId } })))
        throw new AppError('NOT_FOUND');
      await this.prisma.driverRouteMute.createMany({ data: mute, skipDuplicates: true });
    }
    return this.groupNotices(userId);
  }

  async adminList(query: AdminDriversQuery): Promise<AdminDriversPage> {
    const { status, search, cursor, limit } = query;
    const digits = search?.replace(/\D/g, '');
    const plate = plateSchema.safeParse(search);
    const { rating_check_below, rating_min_reviews } = await this.settings.load();
    // REV-2: по одной-двум оценкам не судим
    const lowRating = {
      rating: { lt: rating_check_below },
      reviews: { gte: rating_min_reviews },
    };
    const rows = await this.prisma.driver.findMany({
      where: {
        user: { deletedAt: null },
        AND: [
          status === 'waiting'
            ? WAITING
            : status === 'low_rating'
              ? lowRating
              : status
                ? { status }
                : {},
          search
            ? {
                OR: [
                  { user: { name: { contains: search, mode: 'insensitive' } } },
                  // по двум цифрам нашлись бы почти все
                  ...(digits && digits.length >= 3
                    ? [{ user: { phone: { contains: digits } } }]
                    : []),
                  ...(plate.success
                    ? [{ vehicles: { some: { plate: { contains: plate.data }, isActive: true } } }]
                    : []),
                ],
              }
            : {},
        ],
        // id растёт со временем, поэтому это и порядок, и место, где остановились
        ...(cursor && { id: status === 'waiting' ? { gt: cursor } : { lt: cursor } }),
      },
      include: adminInclude,
      orderBy: { id: status === 'waiting' ? 'asc' : 'desc' },
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map((row) => toAdminCard(row, this.clock.now()));
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  async adminOne(id: string, withDocuments: boolean, tx: Tx = this.prisma): Promise<AdminDriver> {
    const driver = await tx.driver.findUnique({ where: { id }, include: adminInclude });
    if (!driver) throw new AppError('NOT_FOUND');
    return toAdminDriver(driver, this.clock.now(), withDocuments);
  }

  private find(tx: Tx, userId: string): Promise<DriverRow | null> {
    return tx.driver.findUnique({ where: { userId }, include: driverInclude });
  }

  /** Анкета создаётся с первым действием, а не при просмотре. */
  private async lock(tx: Tx, userId: string): Promise<DriverRow> {
    await lockUser(tx, userId);
    const { id } = await tx.driver.upsert({ where: { userId }, create: { userId }, update: {} });
    return this.lockById(tx, id);
  }

  private async lockById(tx: Tx, id: string): Promise<DriverRow> {
    await lockDriver(tx, id);
    const driver = await tx.driver.findUnique({ where: { id }, include: driverInclude });
    if (!driver) throw new AppError('NOT_FOUND');
    return driver;
  }

  private async view(tx: Tx, id: string): Promise<DriverView> {
    const driver = await tx.driver.findUniqueOrThrow({ where: { id }, include: driverInclude });
    return toDriverView(driver, this.clock.now());
  }

  private async wasUsed(tx: Tx, vehicleId: string): Promise<boolean> {
    const [trips, documents] = [
      await tx.trip.count({ where: { vehicleId } }),
      await tx.driverDocument.count({ where: { vehicleId, status: 'approved' } }),
    ];
    return trips + documents > 0;
  }

  /** Такой же номер в эту секунду мог записать другой водитель. */
  private async createVehicle(tx: Tx, driverId: string, input: VehicleInput): Promise<void> {
    const { count } = await tx.vehicle.createMany({
      data: [{ ...input, driverId }],
      skipDuplicates: true,
    });
    if (count === 0) throw invalid('plate', 'taken');
  }
}

/** Пока модератор смотрит, менять нельзя. DOC-5: после отказа тоже, это решает диспетчер. */
function requireEditable({ status }: DriverRow): void {
  if (status === 'pending' || status === 'rejected') throw new AppError('FORBIDDEN');
}

const invalid = (path: string, code: string) =>
  new AppError('VALIDATION', { fields: [{ path, code }] });
