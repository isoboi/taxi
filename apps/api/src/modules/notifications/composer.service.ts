import { Injectable } from '@nestjs/common';
import { format, messages } from '@taxi/i18n';
import {
  addDays,
  buttonNoticeSchema,
  type ButtonPushData,
  CAR_SEATS,
  percent,
  serviceDay,
  serviceMinutes,
  somoni,
  toTime,
} from '@taxi/shared';
import { z } from 'zod';
import { AnswerKeyService } from '../../common/answer-key.service.js';
import { Clock } from '../../common/clock.js';
import { isNight } from '../../common/night.js';
import { countedCancellations, countedNoShows } from '../../common/penalties.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Notification, Prisma } from '../../generated/prisma/client.js';
import type { Language } from '../../generated/prisma/enums.js';
import { changedRoutes, loadRules } from '../money/commission.js';
import { SettingsService } from '../settings/settings.service.js';
import { driverTripInclude, groupDeparture, peopleOf, totalOf } from '../trips/driver-trip-view.js';
import { isNotice, NOTICES, type NoticeName } from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const paramsSchema = z.object({
  tripId: z.string().optional(),
  requestId: z.string().optional(),
  driverId: z.string().optional(),
  userId: z.string().optional(),
  decision: z.enum(['approve', 'needs_photo', 'reject']).optional(),
  count: z.number().optional(),
  questionId: z.string().optional(),
  ruleId: z.string().optional(),
});
type Params = z.infer<typeof paramsSchema>;

const tripInclude = {
  route: { include: { fromCity: true, toCity: true } },
  fromPlace: true,
  seats: { orderBy: { seatNo: 'asc' } },
  requests: { where: { status: { in: ['driver_found', 'confirmed'] } }, include: { seats: true } },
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
  /** Какие кнопки показать под уведомлением. */
  categoryId?: string;
  isSilent: boolean;
  /** После этого сообщение не нужно. */
  until: Date;
}
/** Строка: почему отправлять уже незачем. */
export type Composed = Message | string;
type Text = Pick<Message, 'title' | 'body' | 'until' | 'categoryId'> & {
  sms?: string;
  /** Чем и о чём ответить кнопкой. */
  buttons?: Pick<ButtonPushData, 'key' | 'language' | 'arrive'>;
};

/** Собирает текст из того, что в базе сейчас, и решает, нужно ли ещё это сообщение. */
@Injectable()
export class NoticeComposer {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly keys: AnswerKeyService,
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
    const { tripId, requestId, questionId } = params;
    const { buttons, ...message } = text;
    return {
      ...message,
      type,
      sms: text.sms ?? `${text.title}. ${text.body}`,
      data: {
        type,
        ...(tripId && { tripId }),
        ...(requestId && { requestId }),
        ...(questionId && { questionId }),
        ...buttons,
      },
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
    if (type === 'trip_lost' || type === 'driver_blocked' || type === 'driver_unblocked')
      return this.penaltyText(type, params, language, now);
    if (type === 'passenger_restricted') return this.restrictedText(params, language, now);
    if (type === 'commission_change') return this.commissionText(params, language);
    const { push, search, ui } = messages[language];
    const isRu = language === 'ru';

    const request = params.requestId
      ? await this.prisma.request.findUnique({
          where: { id: params.requestId },
          include: { seats: { orderBy: { seatNo: 'asc' } } },
        })
      : null;
    // об ушедшем сообщаем как раз потому, что заявки больше нет
    const isGone =
      type === 'request_released' || type === 'request_closed' || type === 'cancelled_by_staff';
    // об этих пишем, только пока стоит отметка «Не пришёл»
    const isMissed = type === 'in_car' || type === 'passenger_waiting';
    const isActual = (status: string) => (isMissed ? status === 'no_show' : isActive(status));
    if (params.requestId && (!request || (!isGone && !isActual(request.status))))
      return 'заявки нет';
    const tripId = params.tripId ?? request?.tripId;
    if (request && request.tripId !== tripId) return 'другая поездка';
    const trip = await this.prisma.trip.findUnique({
      where: { id: tripId ?? '' },
      include: tripInclude,
    });
    if (!trip) return 'поездки нет';

    const { departsAt, driver, vehicle, fromPlace } = trip;
    const place = isRu ? fromPlace.nameRu : fromPlace.nameTg;
    const date = (at: Date) => dayMonth(at, language);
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

    const route = format(search.route, routeCities(trip, isRu));
    const { dispatcher_phone: phone } = await this.settings.load();
    const withDispatcher = (text: string) =>
      phone ? `${text} ${format(push.rider_booked.dispatcher, { phone })}` : text;

    if (isQuestionNotice(type)) {
      const question = await this.prisma.question.findUnique({
        where: { id: params.questionId ?? '' },
      });
      if (!question || question.status !== 'open') return 'вопрос закрыт';
      const { expiresAt: until } = question;
      const asked = questionSchema.parse(question.payload);
      const at = asked.departsAt ? new Date(asked.departsAt) : departsAt;
      if (!at) return 'времени ещё нет';
      const taken = request ? request.seats : trip.requests.flatMap((one) => one.seats);
      const total = taken.reduce((sum, { price }) => sum + price + trip.surcharge, 0);
      const values = {
        when: when(at),
        route,
        arrive: arrive(at),
        until: time(until),
        count: taken.length,
        price: somoni(total),
        surchargePrice: somoni(total + (asked.surcharge ?? 0) * taken.length),
      };
      const { title, body, sms } = push[type];
      return {
        title: format(title, values),
        body: format(body, values),
        sms: withDispatcher(format(sms, values)),
        until,
        ...(buttonNoticeSchema.safeParse(type).success && {
          categoryId: type,
          buttons: { key: this.keys.of(question.id), language, arrive: arrive(at) },
        }),
      };
    }
    if (type === 'no_driver_choice') {
      // спрашиваем и тогда, когда точного времени ещё нет
      const question = await this.prisma.question.findUnique({
        where: { id: params.questionId ?? '' },
      });
      if (!question || question.status !== 'open') return 'вопрос закрыт';
      if (hasDriver(trip.status)) return 'водитель есть';
      const { expiresAt: until } = question;
      const { title, body } = push.no_driver_choice;
      const values = { route, until: time(until) };
      const text = format(body, values);
      return { title, body: text, sms: withDispatcher(`${title}. ${text}`), until };
    }
    if (type === 'request_closed' || type === 'cancelled_by_staff') {
      const { title, body } = push[type];
      const text = format(body, { route });
      // срок заявки уже вышел, а сообщить всё равно нужно
      const until = new Date(now.getTime() + DAY_MS);
      return { title, body: text, sms: withDispatcher(`${title}. ${text}`), until };
    }
    if (type === 'rider_booked') {
      if (!request) return 'заявки нет';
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
      const until = departsAt ?? request.windowEnd;
      return { title: '', body: '', sms: withDispatcher(booked), until };
    }
    if (type === 'seat_changed') {
      if (!request) return 'заявки нет';
      const price = request.seats.reduce((sum, seat) => sum + seat.price + trip.surcharge, 0);
      return {
        title: push.seat_changed.title,
        body: format(push.seat_changed.body, {
          seats: seatText.toLowerCase(),
          price: somoni(price),
        }),
        until: departsAt ?? request.windowEnd,
      };
    }

    if (type === 'group_ready') {
      // точного времени может ещё не быть: считаем, как на экране «Группы»
      const settings = await this.settings.load();
      const group = await this.prisma.trip.findUniqueOrThrow({
        where: { id: trip.id },
        include: driverTripInclude,
      });
      const leavesAt = groupDeparture(group, now, settings);
      const count = peopleOf(group);
      if (!leavesAt || count < settings.group_min_people) return 'группу уже не взять';
      const values = { route, when: when(leavesAt), count, price: somoni(totalOf(group)) };
      const { title, body } = push.group_ready;
      return { title, body: format(body, values), until: leavesAt };
    }

    if (!departsAt) return 'времени ещё нет';
    const until = departsAt;
    if (type === 'trip_full') {
      // водителя уже нашли: об этом своё сообщение
      if (trip.status !== 'full') return 'уже не ждёт водителя';
      const body = format(push.trip_full.body, { when: when(departsAt) });
      return { title: push.trip_full.title, body, until };
    }
    if (type === 'driver_cancelled') {
      // уже нашли другого: об этом своё сообщение
      if (hasDriver(trip.status)) return 'водитель есть';
      const { title, body } = push.driver_cancelled;
      return { title, body: format(body, { when: when(departsAt) }), until };
    }
    if (type === 'no_driver_alert') {
      if (hasDriver(trip.status)) return 'водитель есть';
      const { title, body } = push.no_driver_alert;
      return { title, body: format(body, { when: when(departsAt) }), until };
    }
    if (type === 'request_released') {
      const { title, body } = push.request_released;
      const text = format(body, { when: when(departsAt) });
      return { title, body: text, sms: withDispatcher(`${title}. ${text}`), until };
    }
    if (type === 'trip_reassigned' || type === 'trip_closed') {
      if (type === 'trip_reassigned' && driver?.id === params.driverId) return 'поездка снова его';
      const { title, body } = push[type];
      const text = format(body, { route, when: when(departsAt) });
      // отменить могли и после времени выезда, пока шла посадка
      const until = new Date(now.getTime() + DAY_MS);
      return { title, body: text, sms: withDispatcher(`${title}. ${text}`), until };
    }
    if (type === 'passenger_left') {
      const { title, some, all } = push.passenger_left;
      const body = format(trip.status === 'cancelled' ? all : some, { when: when(departsAt) });
      return { title, body, until };
    }
    if (type === 'passenger_waiting') {
      if (!request) return 'заявки нет';
      const { title, body, sms } = push.passenger_waiting;
      const values = { name: request.riderName, phone: request.riderPhone };
      const until = new Date(now.getTime() + DAY_MS);
      return { title, body, sms: format(sms, values), until };
    }
    if (type === 'driver_arrived') {
      // без сети «Я подъехал» доходит поздно: машина могла уже уехать
      if (trip.status !== 'boarding' || !driver || !vehicle) return 'посадка закончилась';
      const { title, body } = push.driver_arrived;
      const values = {
        driver: firstName(driver.user.name),
        car: `${vehicle.model}, ${vehicle.color}`,
        plate: vehicle.plate,
        place,
      };
      return {
        title: format(title, values),
        body: format(body, values),
        until: new Date(now.getTime() + DAY_MS),
      };
    }
    if (!driver || !vehicle || !hasDriver(trip.status)) return 'водителя нет';
    switch (type) {
      case 'driver_found': {
        const values = {
          driver: firstName(driver.user.name),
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
      case 'trip_assigned': {
        if (driver.id !== params.driverId) return 'поездку передали другому';
        const taken = trip.requests.flatMap((one) => one.seats);
        const values = {
          route,
          when: when(departsAt),
          count: taken.length,
          price: somoni(taken.reduce((sum, one) => sum + one.price + trip.surcharge, 0)),
        };
        const { title, body } = push.trip_assigned;
        return { title, body: format(body, values), until };
      }
      case 'short_agreed': {
        const taken = trip.requests.flatMap((one) => one.seats);
        const price = somoni(taken.reduce((sum, one) => sum + one.price + trip.surcharge, 0));
        const { title, body } = push.short_agreed;
        return { title, body: format(body, { price, when: when(departsAt) }), until };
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

  private async restrictedText(
    { userId = '' }: Params,
    language: Language,
    now: Date,
  ): Promise<Text | string> {
    const settings = await this.settings.load();
    const count = await this.prisma.noShow.count({
      where: countedNoShows(userId, settings, now),
    });
    if (count < settings.noshow_limit) return 'ограничения уже нет';
    const { title, body } = messages[language].push.passenger_restricted;
    const values = { count, days: settings.noshow_days };
    return { title: format(title, values), body, until: new Date(now.getTime() + DAY_MS) };
  }

  /** О счёте отмен и блокировке. */
  private async penaltyText(
    type: 'trip_lost' | 'driver_blocked' | 'driver_unblocked',
    { driverId }: Params,
    language: Language,
    now: Date,
  ): Promise<Text | string> {
    const settings = await this.settings.load();
    const { cancel_days: days } = settings;
    const driver = await this.prisma.driver.findUnique({ where: { id: driverId ?? '' } });
    if (!driver) return 'водителя нет';
    const count = await this.prisma.driverCancellation.count({
      where: countedCancellations(driver, settings, now),
    });
    if (type !== 'trip_lost') {
      const block = await this.prisma.driverBlock.findFirst({
        where: { driverId: driver.id, liftedAt: null, endsAt: { gt: now } },
        orderBy: { endsAt: 'desc' },
      });
      if (type === 'driver_unblocked') {
        if (block) return 'снова заблокирован';
        const until = new Date(now.getTime() + DAY_MS);
        return { ...messages[language].push.driver_unblocked, until };
      }
      if (!block) return 'блокировки уже нет';
      const { title, body } = messages[language].push.driver_blocked;
      const values = { date: dayMonth(block.endsAt, language), count, days };
      return { title: format(title, values), body: format(body, values), until: block.endsAt };
    }
    const { title, body } = messages[language].push.trip_lost;
    return { title, body: format(body, { count, days }), until: new Date(now.getTime() + DAY_MS) };
  }

  /** COM-1: ставку могли заменить другой, пока сообщение ждало отправки. */
  private async commissionText(
    { ruleId, driverId }: Params,
    language: Language,
  ): Promise<Text | string> {
    const [rules, driver, routes] = await Promise.all([
      loadRules(this.prisma),
      this.prisma.driver.findUnique({ where: { id: driverId ?? '' } }),
      this.prisma.route.findMany({
        where: { isActive: true },
        include: { fromCity: true, toCity: true },
        orderBy: { id: 'asc' },
      }),
    ]);
    const rule = rules.find(({ id }) => id === ruleId);
    if (!rule || driver?.status !== 'approved') return 'ставки или водителя нет';
    const changed = changedRoutes(rules, rule, driver, routes);
    if (changed.length === 0) return 'ставка у него не меняется';
    const { push, search } = messages[language];
    const { title, all, some } = push.commission_change;
    const names = changed.map((route) =>
      format(search.route, routeCities({ route }, language === 'ru')),
    );
    const values = {
      routes: names.join(', '),
      date: dayMonth(rule.startsAt, language),
      rate: percent(rule.rate),
    };
    const body = format(changed.length === routes.length ? all : some, values);
    return { title, body, until: rule.startsAt };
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

const questionSchema = z.object({
  departsAt: z.string().nullable().optional(),
  surcharge: z.number().optional(),
});
const QUESTION_NOTICES = [
  'ride_confirm',
  'driver_confirm',
  'short_trip',
  'short_surcharge',
  'short_wait',
  'time_offer',
  'in_car',
] as const satisfies NoticeName[];
const isQuestionNotice = (type: NoticeName): type is (typeof QUESTION_NOTICES)[number] =>
  QUESTION_NOTICES.some((one) => one === type);

const firstName = (name: string) => name.split(' ')[0] ?? '';
const time = (at: Date) => toTime(serviceMinutes(at));
const dayMonth = (at: Date, language: Language) => {
  const { search, months } = messages[language];
  const [, month = 1, day = 1] = serviceDay(at).split('-').map(Number);
  return format(search.dayMonth, { day, month: months[month - 1] ?? '' });
};
const isActive = (status: string) =>
  ['searching', 'grouped', 'driver_found', 'confirmed'].includes(status);
const hasDriver = (status: string) => ['assigned', 'confirmed'].includes(status);
const routeCities = ({ route: { fromCity, toCity } }: Pick<Trip, 'route'>, isRu: boolean) =>
  isRu
    ? { from: fromCity.nameRu, to: toCity.nameRu }
    : { from: fromCity.nameTg, to: toCity.nameTg };
