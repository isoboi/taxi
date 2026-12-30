import { format } from '@taxi/i18n';
import { clock, LoadFailed, useErrorText, useLanguage, useTexts } from '@taxi/mobile';
import { type DriverTripList, serviceDay } from '@taxi/shared';
import {
  Banner,
  Button,
  Card,
  EmptyState,
  Header,
  Screen,
  Skeleton,
  Tag,
  type Tone,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSum } from '../groups/parts';
import { useActiveTrips, usePastTrips } from './use-trips';

type Item = DriverTripList['items'][number];

export const TONES: Record<Item['status'], Tone> = {
  gathering: 'wait',
  full: 'wait',
  assigned: 'ok',
  confirmed: 'ok',
  boarding: 'ok',
  in_progress: 'ok',
  completed: 'neutral',
  cancelled: 'neutral',
};

/** «Мои поездки». */
export function TripsScreen() {
  const { trips, ride: t, load } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const active = useActiveTrips();
  const past = usePastTrips();
  const header = <Header title={trips.title} />;
  const error = active.error ?? past.error;

  if (!active.data || !past.data)
    return (
      <Screen header={header}>
        {error ? (
          <LoadFailed
            error={error}
            onRetry={async () => {
              await Promise.all([active.refetch(), past.refetch()]);
            }}
          />
        ) : (
          <>
            <Skeleton height={150} />
            <Skeleton height={150} />
          </>
        )}
      </Screen>
    );

  const ahead = active.data.items;
  const before = past.data.pages.flatMap(({ items }) => items);
  const list = (title: string, items: Item[]) =>
    items.length > 0 && (
      <>
        <Txt variant="heading" accessibilityRole="header">
          {title}
        </Txt>
        {items.map((trip) => (
          <TripItem
            key={trip.id}
            trip={trip}
            onPress={() => router.push({ pathname: '/trip/[id]', params: { id: trip.id } })}
          />
        ))}
      </>
    );
  return (
    <Screen header={header} banner={error && <Banner text={errorText(error)} />}>
      {ahead.length === 0 && before.length === 0 && (
        <EmptyState
          title={t.emptyTitle}
          text={t.emptyText}
          action={{ label: t.find, onPress: () => router.navigate('/') }}
        />
      )}
      {list(trips.active, ahead)}
      {list(trips.past, before)}
      {past.hasNextPage && (
        <Button
          variant="secondary"
          label={past.isFetchNextPageError ? load.retry : trips.more}
          onPress={async () => {
            await past.fetchNextPage();
          }}
        />
      )}
    </Screen>
  );
}

function TripItem({ trip, onPress }: { trip: Item; onPress: () => void }) {
  const { ride: t, car, search, cars, trip: texts } = useMessages();
  const { language } = useLanguage();
  const { date } = useTexts();
  const sum = useSum();
  const { from, to, departsAt, people, ownSeats, money, status } = trip;
  const title = format(cars.routeDay, {
    route: format(search.route, { from: from.city[language], to: to.city[language] }),
    day: date(serviceDay(new Date(departsAt))),
  });
  // DRV-7: машина только со своими людьми ещё никого не взяла
  const isSearching = people === 0 && (status === 'assigned' || status === 'confirmed');
  const label = isSearching ? car.search : t[status];
  const details = [
    format(texts.departAt, { time: clock(departsAt) }),
    format(t.people, { count: people }),
    ...(ownSeats.length > 0 ? [format(car.ownCount, { count: ownSeats.length })] : []),
    sum(money.driver),
  ];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, ...details, label].join(', ')}
      onPress={onPress}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <Card>
        <Txt variant="heading">{title}</Txt>
        <View>
          {details.map((text) => (
            <Txt key={text}>{text}</Txt>
          ))}
        </View>
        <Tag label={label} tone={TONES[status]} />
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({ pressed: { opacity: 0.8 } });
