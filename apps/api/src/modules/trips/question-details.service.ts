import { Injectable } from '@nestjs/common';
import { CAR_SEATS, type SeatNo } from '@taxi/shared';
import { z } from 'zod';
import type { Prisma, Question } from '../../generated/prisma/client.js';
import { toRouteEnd } from '../catalog/route-end.js';
import type { QuestionDetails } from '../questions/questions.service.js';
import { priceOf } from './driver-trip-view.js';
import { ACTIVE } from './statuses.js';

type Tx = Prisma.TransactionClient;

export const payloadSchema = z.object({
  /** Какие ответы подходят водителю неполной машины. */
  options: z.array(z.string()).optional(),
  /** О каком выезде спросили. Он изменился: вопрос закрываем. */
  departsAt: z.string().nullable().optional(),
  /** Доплата за одно место. */
  surcharge: z.number().optional(),
  /** До какого времени ищем водителя. Срок сдвинулся: вопрос уже о другом. */
  until: z.string().optional(),
  /** Сколько заплатит в предложенной машине: место там ещё не его. */
  price: z.number().optional(),
});
export const payloadOf = ({ payload }: Question) => payloadSchema.parse(payload);

const include = {
  route: { include: { fromCity: true, toCity: true } },
  fromPlace: true,
  toPlace: true,
  requests: {
    where: { status: { in: [...ACTIVE] } },
    include: { seats: { orderBy: { seatNo: 'asc' } }, questions: { where: { type: 'surcharge' } } },
  },
} satisfies Prisma.TripInclude;

/** Что показать на экране вопроса. О попутчиках только места (SEAT-12). */
@Injectable()
export class QuestionDetailsService {
  async load(tx: Tx, question: Question): Promise<QuestionDetails> {
    const { requestId, tripId, askedAt } = question;
    const { surcharge, departsAt, price: offered } = payloadOf(question);
    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId ?? '' }, include });
    const mine = requestId
      ? await tx.request.findUniqueOrThrow({ where: { id: requestId }, include: { seats: true } })
      : null;
    const seats = mine ? mine.seats : trip.requests.flatMap((one) => one.seats);
    const price = offered ?? priceOf(seats) + trip.surcharge * seats.length;
    return {
      from: toRouteEnd(trip.route.fromCity, trip.fromPlace),
      to: toRouteEnd(trip.route.toCity, trip.toPlace),
      departsAt: departsAt ?? trip.departsAt?.toISOString() ?? null,
      price,
      surchargePrice: surcharge === undefined ? null : priceOf(seats) + surcharge * seats.length,
      others:
        question.type === 'surcharge'
          ? trip.requests
              .filter(({ id }) => id !== requestId)
              .map(({ seats: taken, agreedSurcharge, questions }) => ({
                seats: taken.map(({ seatNo }) => seatNo as SeatNo),
                hasAgreed:
                  agreedSurcharge !== null
                    ? true
                    : questions.some((one) => one.askedAt >= askedAt && one.answer === 'no')
                      ? false
                      : null,
              }))
          : [],
      alternatives: [],
    };
  }
}

/** Места, которых не хватает до полной машины. */
export const missingSeats = (seats: { status: string }[]) =>
  CAR_SEATS - seats.filter(({ status }) => status === 'taken' || status === 'own').length;
