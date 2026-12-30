import { format } from '@taxi/i18n';
import { ApiFailure, clock, LoadFailed, useApi, useErrorText, useTexts } from '@taxi/mobile';
import { forgetQuestion } from '@taxi/mobile/push';
import {
  answeredSchema,
  type QuestionView,
  questionViewSchema,
  serviceDay,
  somoni,
} from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  Countdown,
  EmptyState,
  Header,
  Row,
  Screen,
  Skeleton,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useQuery } from '@tanstack/react-query';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { z } from 'zod';
import { tripMinutes, useTimeText } from '../search/trip-time';
import { withClock } from '../search/use-live';

const MINUTE_MS = 60_000;
const paramsSchema = z.object({ id: z.uuid() });

export function QuestionScreen() {
  const params = paramsSchema.safeParse(useLocalSearchParams());
  if (!params.success) return <Redirect href="/trips" />;
  return <QuestionById key={params.data.id} id={params.data.id} />;
}

/** Пока только «Вы едете?» (CONF-1). Остальные вопросы добавит T-407. */
function QuestionById({ id }: { id: string }) {
  const { question: t, notify } = useMessages();
  const router = useRouter();
  const api = useApi();
  const errorText = useErrorText();
  const [problem, setProblem] = useState<string | null>(null);
  const { data, error, refetch } = useQuery({
    queryKey: ['question', id],
    queryFn: async () => withClock(await api.call(questionViewSchema, 'GET', `/questions/${id}`)),
  });
  const toTrips = () => router.dismissTo('/trips');
  const header = <Header title={t.title} onBack={toTrips} />;

  if (!data)
    return (
      <Screen header={header}>
        {error ? (
          <LoadFailed
            error={error}
            onRetry={async () => {
              await refetch();
            }}
          />
        ) : (
          <Skeleton height={220} />
        )}
      </Screen>
    );

  const { type, status, requestId } = data;
  const request = requestId && { pathname: '/request/[id]' as const, params: { id: requestId } };
  if (type !== 'ride_confirm') return <Redirect href={request || '/trips'} />;

  if (status !== 'open') {
    const text =
      status === 'answered'
        ? format(notify.done.ride_confirm[data.answer === 'no' ? 'no' : 'yes'], {
            arrive: arriveBy(data),
          })
        : status === 'expired'
          ? t.expired
          : t.closed;
    return (
      <Screen
        header={header}
        footer={
          <BottomBar>
            <Button
              label={t.toTrip}
              onPress={() => (request ? router.replace(request) : toTrips())}
            />
          </BottomBar>
        }
      >
        <EmptyState title={text} />
      </Screen>
    );
  }

  const answer = async (value: 'yes' | 'no') => {
    setProblem(null);
    try {
      await api.call(answeredSchema, 'POST', `/questions/${id}/answer`, { answer: value });
    } catch (failure) {
      // время вышло или поездка изменилась: покажем, что стало
      if (!(failure instanceof ApiFailure) || failure.code !== 'QUESTION_CLOSED')
        return setProblem(errorText(failure));
    }
    await refetch();
    await forgetQuestion(id).catch(() => undefined);
  };
  return (
    <Screen
      header={header}
      banner={problem && <Banner text={problem} />}
      footer={
        <BottomBar>
          <Button label={notify.buttons.ride_confirm.yes} onPress={() => answer('yes')} />
          <Button
            variant="secondary"
            label={notify.buttons.ride_confirm.no}
            onPress={() => answer('no')}
          />
        </BottomBar>
      }
    >
      <Card>
        <Txt variant="small" color="muted">
          {t.left}
        </Txt>
        <Countdown
          variant="title"
          until={new Date(data.expiresAt)}
          serverOffset={data.clockOffset}
          onEnd={() => void refetch()}
        />
      </Card>
      <Trip question={data} />
    </Screen>
  );
}

/** Чтобы решить, человеку нужно видеть, о какой поездке спрашивают. */
function Trip({ question }: { question: QuestionView }) {
  const { question: t, booked, search } = useMessages();
  const texts = useTexts();
  const timeText = useTimeText();
  const { departsAt, price } = question;
  return (
    <Card>
      <Txt variant="heading">{texts.route(question)}</Txt>
      {departsAt && (
        <>
          <Txt>
            {texts.date(serviceDay(new Date(departsAt)))}.{' '}
            {timeText(tripMinutes({ departsAt, window: { start: departsAt, end: departsAt } }))}
          </Txt>
          <Row label={t.arrive} value={arriveBy(question)} />
        </>
      )}
      <Row label={booked.sum} value={format(search.price, { sum: somoni(price) })} />
      <Txt variant="small" color="muted">
        {t.leave}
      </Txt>
    </Card>
  );
}

const arriveBy = ({ departsAt, from }: QuestionView) =>
  departsAt
    ? clock(new Date(Date.parse(departsAt) - from.place.arriveBeforeMin * MINUTE_MS).toISOString())
    : '';
