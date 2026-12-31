import { Injectable } from '@nestjs/common';
import type {
  SeatNo,
  StaffRequest,
  StaffRequestResult,
  StaffSearch,
  StaffSearchResult,
} from '@taxi/shared';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { SettingsService } from '../settings/settings.service.js';
import { type Booking, bookingByPhone } from './booking.js';
import { restrictedUntil } from './limits.js';
import { RequestsService } from './requests.service.js';
import { SearchService } from './search.service.js';
import { SeatsService } from './seats.service.js';
import { ACTIVE } from './statuses.js';

type Tx = Prisma.TransactionClient;

/** Заявка по звонку: человека записывает сотрудник. */
@Injectable()
export class PhoneRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly searches: SearchService,
    private readonly seats: SeatsService,
    private readonly requests: RequestsService,
  ) {}

  async search(staffId: string, query: StaffSearch): Promise<StaffSearchResult> {
    const { now, fits, later } = await this.searches.onTime({ staffId }, query);
    const rows = await this.prisma.request.findMany({
      where: {
        tripId: { in: [...fits, ...later].map(({ id }) => id) },
        status: { in: [...ACTIVE] },
      },
      select: {
        tripId: true,
        riderName: true,
        seats: { select: { seatNo: true }, orderBy: { seatNo: 'asc' } },
      },
      orderBy: { id: 'asc' },
    });
    const withRiders = (cars: typeof fits) =>
      cars.map((car) => ({
        ...car,
        riders: rows
          .filter(({ tripId }) => tripId === car.id)
          .map(({ riderName, seats }) => ({ name: riderName, seats: toNumbers(seats) })),
      }));
    return {
      now: now.toISOString(),
      items: withRiders(fits),
      later: withRiders(later),
      passenger: query.phone ? await this.passenger(query.phone, now) : null,
    };
  }

  async create(
    tx: Tx,
    staffId: string,
    input: StaffRequest,
  ): Promise<{ result: StaffRequestResult; booking: Booking }> {
    const booking = await bookingByPhone(tx, staffId, input.rider);
    const id =
      input.car === 'trip'
        ? await this.seats.takeByStaff(tx, input.tripId, staffId, booking, input)
        : await this.requests.add(tx, booking, { ...input, isUrgent: false });
    return { result: await this.result(tx, id), booking };
  }

  /** CALL-2: ограничение показываем, решает диспетчер. */
  private async passenger(phone: string, now: Date): Promise<StaffSearchResult['passenger']> {
    const user = await this.prisma.user.findUnique({ where: { phone } });
    if (!user) return null;
    const until = await restrictedUntil(this.prisma, await this.settings.load(), user.id, now);
    return { name: user.name, restrictedUntil: until?.toISOString() ?? null };
  }

  private async result(tx: Tx, id: string): Promise<StaffRequestResult> {
    const { trip, seats, status } = await tx.request.findUniqueOrThrow({
      where: { id },
      include: { seats: { orderBy: { seatNo: 'asc' } }, trip: { include: { seats: true } } },
    });
    if (!trip) throw new Error(`Заявка ${id} без поездки`);
    return {
      requestId: id,
      tripId: trip.id,
      status,
      seats: toNumbers(seats),
      price: seats.reduce((sum, { price }) => sum + price, 0),
      window: { start: trip.windowStart.toISOString(), end: trip.windowEnd.toISOString() },
      departsAt: trip.departsAt?.toISOString() ?? null,
      people: trip.seats.filter(({ status }) => status === 'taken' || status === 'own').length,
    };
  }
}

const toNumbers = (seats: { seatNo: number }[]) => seats.map(({ seatNo }) => seatNo as SeatNo);
