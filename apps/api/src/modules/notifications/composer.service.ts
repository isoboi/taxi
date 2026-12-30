import { Injectable } from '@nestjs/common';
import { format, messages } from '@taxi/i18n';
import {
  addDays,
  CAR_SEATS,
  serviceDay,
  serviceMinutes,
  type Settings,
  somoni,
  toMinutes,
  toTime,
} from '@taxi/shared';
import { z } from 'zod';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Notification, Prisma } from '../../generated/prisma/client.js';
import type { Language } from '../../generated/prisma/enums.js';
import { SettingsService } from '../settings/settings.service.js';
import { isNotice, NOTICES, type NoticeName } from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const paramsSchema = z.object({
  tripId: z.string().optional(),
  requestId: z.string().optional(),
  driverId: z.string().optional(),
  decision: z.enum(['approve', 'needs_photo', 'reject']).optional(),
  count: z.number().optional(),
});
type Params = z.infer<typeof paramsSchema>;

const tripInclude = {
  route: { include: { fromCity: true, toCity: true } },
  fromPlace: true,
  seats: { orderBy: { seatNo: 'asc' } },
  driver: { include: { user: true } },
  vehicle: true,
} satisfies Prisma.TripInclude;
type Trip = Prisma.TripGetPayload<{ include: typeof tripInclude }>;

export interface Message {
  type: NoticeName;
  title: string;
  body: string;
  /** Текст SMS: телефоны бывают только здесь, push видят на экране блокировки. */
  sms: string;
  data: Record<string, string>;
  isSilent: boolean;
  /** После этого сообщение не нужно. */
  until: Date;
}
/** Строка: почему отправлять уже незачем. */
export type Composed = Message | string;
type Text = Pick<Message, 'title' | 'body' | 'until'> & { sms?: string };

/** Собирает текст из того, что в базе сейчас, и решает, нужно ли ещё это сообщение. */
@Injectable()
export class NoticeComposer {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
  ) {}

  async compose(notice: Notification): Promise<Composed> {
    const { type, language, createdAt } = notice;
    if (!isNotice(type)) throw new Error(`Неизвестное уведомление ${type}`);
    const now = this.clock.now();
    // worker долго стоял: вчерашняя новость только запутает
    if (now.getTime() - createdAt.getTime() > DAY_MS) return 'устарело';
    if (await this.hasNewer(notice)) return 'есть новее';
    const params = paramsSchema.parse(notice.params);
    const text = await this.text(type, params, language, now);
    if (typeof text === 'string') return text;
    if (text.until <= now) return 'время прошло';
    const { tripId, requestId } = params;
    return {
      ...text,
      type,
      sms: text.sms ?? `${text.title}. ${text.body}`,
      data: { type, ...(tripId && { tripId }), ...(requestId && { requestId }) },
      isSilent: NOTICES[type].isQuietAtNight && isNight(now, await this.settings.load()),
    };
  }

  /** Текст всегда свежий, поэтому из двух одинаковых сообщений подряд хватит последнего. */
  private async hasNewer({ type, dedupeKey, createdAt }: Notification): Promise<boolean> {
    const [, subject] = dedupeKey.split(':');
    const count = await this.prisma.notification.count({
      where: { createdAt: { gt: createdAt }, dedupeKey: { startsWith: `${type}:${subject}:` } },
    });
    return count > 0;
  }

  private async text(
    type: NoticeName,
    params: Params,
    language: Language,
    now: Date,
  ): Promise<Text | string> {
    if (type === 'document_result') return this.documentText(params, language, now);
    const { push, search, ui, months } = messages[language];
    const isRu = language === 'ru';

    const request = params.requestId
      ? await this.prisma.request.findUnique({
          where: { id: params.requestId },
          include: { seats: { orderBy: { seatNo: 'asc' } } },
        })
      : null;
    if (params.requestId && (!request || !isActive(request.status))) return 'заявки нет';
    const tripId = params.tripId ?? request?.tripId;
    if (request && request.tripId !== tripId) return 'другая поездка';
    const trip = await this.prisma.trip.findUnique({
      where: { id: tripId ?? '' },
      include: tripInclude,
    });
    if (!trip) return 'поездки нет';

    const { departsAt, driver, vehicle, fromPlace } = trip;
    const place = isRu ? fromPlace.nameRu : fromPlace.nameTg;
    const date = (at: Date) => {
      const [, month = 1, day = 1] = serviceDay(at).split('-').map(Number);
      return format(search.dayMonth, { day, month: months[month - 1] ?? '' });
    };
    const when = (at: Date) => {
      const day = serviceDay(at);
      const today = serviceDay(now);
      const template =
        day === today ? push.today : day === addDays(today, 1) ? push.tomorrow : push.onDay;
      return format(template, { time: time(at), date: date(at) });
    };
    const arrive = (at: Date) => time(new Date(at.getTime() - fromPlace.arriveBeforeMin * 60_000));
    const names = [ui.seat1, ui.seat2, ui.seat3, ui.seat4];
    const seats = request?.seats.map(({ seatNo }) => names[seatNo - 1]) ?? [];
    const seatText = seats.length === CAR_SEATS ? search.wholeCar : seats.join(', ');

    if (type === 'rider_booked') {
      if (!request) return 'заявки нет';
      const route = format(search.route, routeCities(trip, isRu));
      const { dispatcher_phone: phone } = await this.settings.load();
      const booked = departsAt
        ? format(push.rider_booked.exact, {
            route,
            when: when(departsAt),
            arrive: arrive(departsAt),
          })
        : format(push.rider_booked.window, {
            route,
            date: date(request.windowStart),
            from: time(request.windowStart),
            to: time(request.windowEnd),
          });
      const sms = phone ? `${booked} ${format(push.rider_booked.dispatcher, { phone })}` : booked;
      return { title: '', body: '', sms, until: departsAt ?? request.windowEnd };
    }
    if (type === 'seat_changed') {
      if (!request) return 'заявки нет';
      const price = request.seats.reduce((sum, seat) => sum + seat.price, 0);
      return {
        title: push.seat_changed.title,
        body: format(push.seat_changed.body, {
          seats: seatText.toLowerCase(),
          price: somoni(price),
        }),
        until: departsAt ?? request.windowEnd,
      };
    }

    if (!departsAt) return 'времени ещё нет';
    const until = departsAt;
    if (type === 'trip_full') {
      // водителя уже нашли: об этом своё сообщение
      if (trip.status !== 'full') return 'уже не ждёт водителя';
      const body = format(push.trip_full.body, { when: when(departsAt) });
      return { title: push.trip_full.title, body, until };
    }
    if (!driver || !vehicle || !hasDriver(trip.status)) return 'водителя нет';
    switch (type) {
      case 'driver_found': {
        const values = {
          driver: driver.user.name.split(' ')[0] ?? '',
          phone: driver.user.phone ?? '',
          car: `${vehicle.model}, ${vehicle.color}`,
          plate: vehicle.plate,
          when: when(departsAt),
          arrive: arrive(departsAt),
          place,
        };
        const { title, body, sms } = push.driver_found;
        return { title, body: format(body, values), sms: format(sms, values), until };
      }
      case 'time_changed':
        return {
          title: format(push.time_changed.title, { time: time(departsAt) }),
          body: format(push.time_changed.body, {
            when: when(departsAt),
            arrive: arrive(departsAt),
          }),
          until,
        };
      case 'seat_taken': {
        const body = format(push.seat_taken.body, { seats: seatText, when: when(departsAt) });
        return { title: push.seat_taken.title, body, until };
      }
      case 'riders_found':
        return {
          title: format(push.riders_found.title, { count: params.count ?? 1 }),
          body: format(push.riders_found.body, { when: when(departsAt) }),
          until,
        };
    }
  }

  private async documentText(
    { driverId, decision }: Params,
    language: Language,
    now: Date,
  ): Promise<Text | string> {
    const driver = await this.prisma.driver.findUnique({
      where: { id: driverId ?? '' },
      include: { documents: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] } },
    });
    if (!driver || !decision) return 'анкеты нет';
    const text = messages[language].push[`document_${decision}`];
    const latest = driver.documents.filter(
      (one, i, all) => all.findIndex(({ type }) => type === one.type) === i,
    );
    const reasons =
      decision === 'reject'
        ? [driver.statusReason]
        : latest.filter(({ status }) => status === 'needs_photo').map((one) => one.reason);
    // уже переснял и отправил снова
    if (decision !== 'approve' && reasons.every((reason) => !reason)) return 'причины уже нет';
    return {
      title: text.title,
      body: format(text.body, { reason: [...new Set(reasons.filter(Boolean))].join(', ') }),
      until: new Date(now.getTime() + DAY_MS),
    };
  }
}

const time = (at: Date) => toTime(serviceMinutes(at));
const isActive = (status: string) =>
  ['searching', 'grouped', 'driver_found', 'confirmed'].includes(status);
const hasDriver = (status: string) => ['assigned', 'confirmed'].includes(status);
const routeCities = ({ route: { fromCity, toCity } }: Trip, isRu: boolean) =>
  isRu
    ? { from: fromCity.nameRu, to: toCity.nameRu }
    : { from: fromCity.nameTg, to: toCity.nameTg };

/** quiet_from позже quiet_to: ночь переходит через полночь. */
export function isNight(now: Date, { quiet_from, quiet_to }: Settings): boolean {
  const at = serviceMinutes(now);
  const [from, to] = [toMinutes(quiet_from), toMinutes(quiet_to)];
  return from <= to ? at >= from && at < to : at >= from || at < to;
}
