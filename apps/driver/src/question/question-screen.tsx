import { format } from '@taxi/i18n';
import { clock, LoadFailed, MeetingPlace, useErrorText, useLanguage, useTexts } from '@taxi/mobile';
import { type QuestionView, serviceDay } from '@taxi/shared';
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
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { z } from 'zod';
import { CommissionRows, useSum } from '../groups/parts';
import { useTrip } from '../trips/use-trips';
import { useConfirm, useQuestion } from './use-question';

const MINUTE_MS = 60_000;

export function QuestionScreen() {
  const id = z.uuid().safeParse(useLocalSearchParams().id);
  if (!id.success) return <Redirect href="/trips" />;
  return <QuestionById key={id.data} id={id.data} />;
}

/** 4. Подтверждение (CONF-1). «Ехать ли с тремя» добавит T-410. */
function QuestionById({ id }: { id: string }) {
  const { question: t, notify, driverQuestion, driverCancel, ride } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const confirm = useConfirm();
  const [failure, setFailure] = useState<unknown>(null);
  const { data, error, refetch } = useQuestion(id);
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

  const { type, status, tripId } = data;
  const trip = tripId && { pathname: '/trip/[id]' as const, params: { id: tripId } };
  if (type !== 'ride_confirm' || !tripId) return <Redirect href={trip || '/trips'} />;

  if (status !== 'open') {
    const isGoing = status === 'answered';
    const text = isGoing
      ? format(notify.done.driver_confirm.yes, { arrive: arriveBy(data) })
      : status === 'expired'
        ? t.expired
        : t.closed;
    return (
      <Screen
        header={header}
        footer={
          <BottomBar>
            {/* промолчал: поездка уже не его, открывать нечего (CONF-3) */}
            <Button
              label={isGoing ? t.toTrip : ride.toTrips}
              onPress={() => (isGoing && trip ? router.replace(trip) : toTrips())}
            />
          </BottomBar>
        }
      >
        <EmptyState title={text} />
      </Screen>
    );
  }

  return (
    <Screen
      header={header}
      banner={failure ? <Banner text={errorText(failure)} /> : undefined}
      footer={
        <BottomBar>
          <Button
            label={notify.buttons.driver_confirm.yes}
            onPress={async () => {
              setFailure(null);
              await confirm(id, tripId).catch(setFailure);
            }}
          />
          <Button
            variant="secondary"
            label={driverCancel.open}
            onPress={() =>
              router.push({
                pathname: '/trip/[id]/cancel',
                params: { id: tripId, question: id },
              })
            }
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
        <Txt variant="small" color="muted">
          {driverQuestion.silence}
        </Txt>
      </Card>
      <About question={data} tripId={tripId} />
    </Screen>
  );
}

/** Чтобы решить, водителю нужно видеть, о какой поездке спрашивают. */
function About({ question, tripId }: { question: QuestionView; tripId: string }) {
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

const arriveBy = ({ departsAt, from }: QuestionView) =>
  departsAt
    ? clock(new Date(Date.parse(departsAt) - from.place.arriveBeforeMin * MINUTE_MS).toISOString())
    : '';
