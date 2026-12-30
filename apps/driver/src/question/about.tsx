import { format } from '@taxi/i18n';
import { clock, MeetingPlace, useLanguage, useTexts } from '@taxi/mobile';
import { type QuestionView, serviceDay } from '@taxi/shared';
import { Card, Countdown, Row, Txt, useMessages } from '@taxi/ui';
import { CommissionRows, useSum } from '../groups/parts';
import { useTrip } from '../trips/use-trips';

const MINUTE_MS = 60_000;

/** Таймер и чем грозит молчание. */
export function TimeLeft({
  question,
  onEnd,
}: {
  question: QuestionView & { clockOffset: number };
  onEnd: () => void;
}) {
  const { question: t, driverQuestion } = useMessages();
  return (
    <Card>
      <Txt variant="small" color="muted">
        {t.left}
      </Txt>
      <Countdown
        variant="title"
        until={new Date(question.expiresAt)}
        serverOffset={question.clockOffset}
        onEnd={onEnd}
      />
      <Txt variant="small" color="muted">
        {driverQuestion.silence}
      </Txt>
    </Card>
  );
}

/** Чтобы решить, водителю нужно видеть, о какой поездке спрашивают. */
export function About({ question, tripId }: { question: QuestionView; tripId: string }) {
  const { ride: t, groups, search } = useMessages();
  const { language } = useLanguage();
  const texts = useTexts();
  const sum = useSum();
  // людей и доход знает поездка. Не загрузилась: ответить можно и без них
  const trip = useTrip(tripId).data;
  const { from, to, departsAt } = question;
  return (
    <>
      <Card>
        <Txt variant="heading">
          {format(search.route, { from: from.city[language], to: to.city[language] })}
        </Txt>
        {departsAt && (
          <Row
            label={t.departure}
            value={format(groups.timeDay, {
              time: clock(departsAt),
              day: texts.date(serviceDay(new Date(departsAt))),
            })}
          />
        )}
        {trip && (
          <>
            <Txt>{format(t.people, { count: trip.people })}</Txt>
            <CommissionRows money={trip.money} />
            <Row label={groups.youGet} value={sum(trip.money.driver)} />
          </>
        )}
      </Card>
      <MeetingPlace from={from} hint={format(groups.arriveBy, { time: arriveBy(question) })} />
    </>
  );
}

/** К какому времени быть на месте. */
export const arriveBy = ({ departsAt, from }: Pick<QuestionView, 'departsAt' | 'from'>) =>
  departsAt
    ? clock(new Date(Date.parse(departsAt) - from.place.arriveBeforeMin * MINUTE_MS).toISOString())
    : '';
