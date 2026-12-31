import { format } from '@taxi/i18n';
import {
  callPhone,
  clock,
  LoadFailed,
  MeetingPlace,
  useErrorText,
  useLanguage,
  useTexts,
} from '@taxi/mobile';
import { type DriverTrip, serviceDay } from '@taxi/shared';
import {
  Banner,
  Button,
  Card,
  EmptyState,
  Header,
  Row,
  Screen,
  Skeleton,
  Tag,
  Txt,
  useMessages,
} from '@taxi/ui';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { z } from 'zod';
import { CommissionRows, RiderLine, useSum } from '../groups/parts';
import { codeOf } from '../groups/use-groups';
import { useOpenQuestion } from '../question/use-question';
import { CarSearch, CarSeats, CarTime, Withdraw } from './my-car';
import { TONES } from './trips-screen';
import { useTrip } from './use-trips';

/** Взятая поездка. Посадка, путь и завершение появятся в T-504. */
export function TripScreen() {
  const id = z.uuid().safeParse(useLocalSearchParams().id);
  if (!id.success) return <Redirect href="/trips" />;
  return <Trip id={id.data} />;
}

function Trip({ id }: { id: string }) {
  const { ride: t } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const { data, error, refetch } = useTrip(id);
  const back = () => router.dismissTo('/trips');
  if (codeOf(error) === 'NOT_FOUND')
    return (
      <Screen header={<Header title={t.title} onBack={back} />}>
        <EmptyState title={t.notFound} action={{ label: t.toTrips, onPress: back }} />
      </Screen>
    );
  if (data)
    return (
      <Details
        trip={data}
        banner={error ? <Banner text={errorText(error)} /> : undefined}
        onRefresh={refetch}
        onBack={back}
      />
    );
  return (
    <Screen header={<Header title={t.title} onBack={back} />}>
      {error ? (
        <LoadFailed
          error={error}
          onRetry={async () => {
            await refetch();
          }}
        />
      ) : (
        <>
          <Skeleton height={160} />
          <Skeleton height={260} />
        </>
      )}
    </Screen>
  );
}

interface DetailsProps {
  trip: DriverTrip;
  banner: ReactNode;
  onRefresh: () => Promise<unknown>;
  onBack: () => void;
}

function Details({ trip, banner, onRefresh, onBack }: DetailsProps) {
  const { ride: t, car, groups, search, cars, driverCancel, driverQuestion } = useMessages();
  const router = useRouter();
  const { language } = useLanguage();
  const texts = useTexts();
  const sum = useSum();
  const { from, to, departsAt, arriveBy, status, money, ownSeats } = trip;
  const isAhead = status === 'assigned' || status === 'confirmed';
  // 3б: водитель собирает машину сам
  const isMine = trip.isDriverCar && isAhead;
  const isEmpty = trip.riders.length === 0;
  const question = useOpenQuestion(trip.id, isAhead && !isEmpty);
  const toQuestion = () =>
    question && router.push({ pathname: '/question/[id]', params: { id: question.id } });
  // CANC-13: там отказ без штрафа
  const isShort = question?.type === 'short_trip';
  return (
    <Screen
      header={
        <Header
          title={isMine ? car.title : t.title}
          subtitle={format(cars.routeDay, {
            route: format(search.route, { from: from.city[language], to: to.city[language] }),
            day: texts.date(serviceDay(new Date(departsAt))),
          })}
          onBack={onBack}
        />
      }
      banner={banner}
    >
      {question && (
        <Card>
          <Txt>
            {format(isShort ? driverQuestion.askShort : driverQuestion.askConfirm, {
              time: clock(question.expiresAt),
            })}
          </Txt>
          <Button label={driverQuestion.submit} onPress={() => void toQuestion()} />
        </Card>
      )}
      {isMine && <CarSeats trip={trip} />}
      {isMine && <CarTime trip={trip} onRefresh={onRefresh} />}
      {isMine && <CarSearch trip={trip} />}
      <Card>
        {/* пассажиров ещё нет: «Взята» было бы неправдой */}
        {!(isMine && isEmpty) && <Tag label={t[status]} tone={TONES[status]} />}
        {!isMine && <Row label={t.departure} value={clock(departsAt)} />}
        {ownSeats.length > 0 && <Txt>{format(car.ownCount, { count: ownSeats.length })}</Txt>}
        <CommissionRows money={money} />
        <Row label={groups.youGet} value={sum(money.driver)} />
      </Card>
      <MeetingPlace from={from} hint={format(groups.arriveBy, { time: clock(arriveBy) })} />
      {trip.riders.map(({ phone, ...rider }) => (
        <Card key={rider.requestId}>
          <RiderLine rider={rider} name={rider.name} />
          {/* SAFE-3: у давней поездки телефона нет */}
          {phone && (
            <Button
              variant="secondary"
              label={t.call}
              accessibilityLabel={format(t.callName, { name: rider.name })}
              onPress={() => callPhone(phone)}
            />
          )}
        </Card>
      ))}
      {isAhead && !isEmpty && (
        <Button
          variant="secondary"
          label={driverCancel.open}
          onPress={() =>
            isShort
              ? void toQuestion()
              : router.push({ pathname: '/trip/[id]/cancel', params: { id: trip.id } })
          }
        />
      )}
      {isMine && isEmpty && <Withdraw id={trip.id} onRefresh={onRefresh} />}
      {isMine && <Button variant="secondary" label={search.done} onPress={onBack} />}
    </Screen>
  );
}
