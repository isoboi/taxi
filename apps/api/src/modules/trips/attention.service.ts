import { Injectable } from '@nestjs/common';
import {
  addDays,
  type Attention,
  type AttentionTaken,
  type AttentionType,
  serviceDay,
  type Summary,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Staff } from '../../generated/prisma/client.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { adminInclude, closedBy, isExpiredBy, isValidOn } from '../drivers/driver-view.js';
import { SosService } from '../safety/sos.service.js';
import { BoardingService } from './boarding.service.js';
import { InCarService } from './in-car.service.js';
import { dayOf } from './minutes.js';
import { NoDriverService } from './no-driver.service.js';
import { RideConfirmService } from './ride-confirm.service.js';

type Tx = Prisma.TransactionClient;
type Case = Attention['items'][number];

type TripCase = Exclude<Case, { type: 'sos' }>;

const until = (one: TripCase) => (one.type === 'no_driver' ? one.until : one.departsAt);
/** SOS важнее всего, дальше по времени. Время в ISO одной длины: порядок строк это порядок времени. */
const order = (one: Case) => (one.type === 'sos' ? `0 ${one.createdAt}` : `1 ${until(one)}`);

/** Первая страница админки: числа и «Требует внимания», ATT-1…ATT-3. */
@Injectable()
export class AttentionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly noDriver: NoDriverService,
    private readonly confirms: RideConfirmService,
    private readonly inCar: InCarService,
    private readonly boarding: BoardingService,
    private readonly sos: SosService,
  ) {}

  async list(): Promise<Attention> {
    const [found, owners] = await Promise.all([
      this.find(),
      this.prisma.attentionOwner.findMany({ include: { staff: true } }),
    ]);
    const ownerOf = ({ type, id }: Case) => {
      const owner = owners.find((one) => one.type === type && one.caseId === id);
      return owner ? { id: owner.staff.id, name: owner.staff.name } : null;
    };
    return {
      items: found
        // у SOS ответственный записан в самом случае
        .map((one) => (one.type === 'sos' ? one : { ...one, assignee: ownerOf(one) }))
        .sort((a, b) => (order(a) < order(b) ? -1 : 1)),
    };
  }

  /** ATT-2: кто первый, того и случай. isNew: взяли именно сейчас. */
  async take(
    tx: Tx,
    type: AttentionType,
    caseId: string,
    staffId: string,
  ): Promise<AttentionTaken & { isNew: boolean }> {
    if (type === 'sos') return this.sos.take(tx, caseId, staffId);
    const isActual = (await this.find()).some((one) => one.type === type && one.id === caseId);
    if (!isActual) throw new AppError('NOT_FOUND');
    const { count } = await tx.attentionOwner.createMany({
      data: { type, caseId, staffId, takenAt: this.clock.now() },
      skipDuplicates: true,
    });
    const owner = await tx.attentionOwner.findUnique({
      where: { type_caseId: { type, caseId } },
      include: { staff: true },
    });
    return {
      // null: пока ждали, его уже отпустили
      assignee: owner && { id: owner.staff.id, name: owner.staff.name },
      isNew: count > 0,
    };
  }

  /** ATT-2. Ответ: был ли у случая ответственный. */
  async release(
    tx: Tx,
    type: AttentionType,
    caseId: string,
    staff: Pick<Staff, 'id' | 'role'>,
  ): Promise<boolean> {
    if (type === 'sos') return this.sos.release(tx, caseId, staff);
    const { id: staffId, role } = staff;
    const where = { type, caseId };
    const { count } = await tx.attentionOwner.deleteMany({
      where: { ...where, ...(role !== 'admin' && { staffId }) },
    });
    if (count === 0 && (await tx.attentionOwner.count({ where })) > 0)
      throw new AppError('FORBIDDEN');
    return count > 0;
  }

  async summary(): Promise<Summary> {
    const now = this.clock.now();
    const today = serviceDay(now);
    const days = [today, addDays(today, 1)];
    const [trips, drivers] = await Promise.all([
      this.prisma.trip.findMany({
        where: {
          serviceDate: { in: days.map((day) => new Date(day)) },
          status: { not: 'cancelled' },
        },
        select: {
          serviceDate: true,
          driverId: true,
          _count: { select: { seats: { where: { status: 'taken' } } } },
        },
      }),
      this.prisma.driver.findMany({
        where: { status: 'approved', user: { deletedAt: null } },
        include: adminInclude,
      }),
    ]);
    const open = drivers.filter((driver) => closedBy(driver, now) === null);
    return {
      days: days.map((date) => {
        const here = trips.filter((trip) => dayOf(trip) === date);
        const busy = new Set(here.map(({ driverId }) => driverId));
        const people = here.filter(({ driverId }) => !driverId).map(({ _count }) => _count.seats);
        return {
          date,
          trips: here.filter(({ driverId }) => driverId).length,
          alone: people.filter((count) => count === 1).length,
          groups: people.filter((count) => count > 1).length,
          freeDrivers: open.filter((one) => !busy.has(one.id) && isValidOn(one, date)).length,
        };
      }),
    };
  }

  private async find(): Promise<Case[]> {
    const found = await Promise.all([
      this.noDriver.attention(),
      this.confirms.attention(),
      this.expiredDocuments(),
      this.inCar.attention(),
      this.boarding.attention(),
      this.sos.attention(),
    ]);
    return found.flat();
  }

  /** DOC-1: поездка остаётся за водителем, кто поедет, решает диспетчер. */
  private async expiredDocuments(): Promise<Case[]> {
    const trips = await this.prisma.trip.findMany({
      where: {
        status: { in: ['assigned', 'confirmed', 'boarding'] },
        departsAt: { gt: this.clock.now() },
        seats: { some: { status: 'taken' } },
        // отбираем по базе только тех, у кого вообще есть срок: таких проверяем точно
        driver: { documents: { some: { status: 'approved', expiresAt: { not: null } } } },
      },
      include: {
        driver: { include: adminInclude },
        route: { include: { fromCity: true, toCity: true } },
        fromPlace: true,
        toPlace: true,
        _count: { select: { seats: { where: { status: 'taken' } } } },
      },
    });
    return trips.flatMap((trip) => {
      const { id, driver, departsAt, route } = trip;
      if (!driver || !departsAt || !isExpiredBy(driver, dayOf(trip))) return [];
      return {
        type: 'driver_document' as const,
        id,
        assignee: null,
        tripId: id,
        from: toRouteEnd(route.fromCity, trip.fromPlace),
        to: toRouteEnd(route.toCity, trip.toPlace),
        departsAt: departsAt.toISOString(),
        driver: { id: driver.id, name: driver.user.name, phone: driver.user.phone },
        people: trip._count.seats,
      };
    });
  }
}
