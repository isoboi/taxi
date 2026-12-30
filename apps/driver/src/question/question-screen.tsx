import { format } from '@taxi/i18n';
import { LoadFailed, useErrorText } from '@taxi/mobile';
import {
  Banner,
  BottomBar,
  Button,
  EmptyState,
  Header,
  Screen,
  Skeleton,
  useMessages,
} from '@taxi/ui';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { z } from 'zod';
import { About, arriveBy, TimeLeft } from './about';
import { ShortQuestion } from './short-question';
import { useAnswer, useQuestion } from './use-question';

export function QuestionScreen() {
  const id = z.uuid().safeParse(useLocalSearchParams().id);
  if (!id.success) return <Redirect href="/trips" />;
  return <QuestionById key={id.data} id={id.data} />;
}

/** 4. Подтверждение (CONF-1) или «Ехать ли с тремя» (SHORT-1). */
function QuestionById({ id }: { id: string }) {
  const { question: t, notify, driverCancel, ride } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const answer = useAnswer();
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
  if (type === 'short_trip' && tripId)
    return <ShortQuestion question={data} tripId={tripId} onRefresh={refetch} />;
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
              await answer(id, tripId, 'yes').catch(setFailure);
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
      <TimeLeft question={data} onEnd={() => void refetch()} />
      <About question={data} tripId={tripId} />
    </Screen>
  );
}
