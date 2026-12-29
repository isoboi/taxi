import { format } from '@taxi/i18n';
import { LoadFailed, useApi, useErrorText, useLanguage } from '@taxi/mobile';
import { requestListSchema, type RequestView, serviceDay, somoni } from '@taxi/shared';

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
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useIsFocused, useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { tripMinutes, useTimeLeft, useTimeText } from '../search/trip-time';
import { useCatalog, useTexts } from '../search/use-catalog';
import { useChoice } from '../search/use-choice';
import { useLive } from '../search/use-live';

export function useActiveRequests() {
  const api = useApi();
  const queryKey = ['requests', 'active'];
  return useQuery({
    queryKey,
    queryFn: () => api.call(requestListSchema, 'GET', '/requests?scope=active'),
    ...useLive('requests', queryKey),
  });
}

/** «Мои поездки». */
export function TripsScreen() {
  const { trips: t, load } = useMessages();
  const api = useApi();
  const router = useRouter();
  const errorText = useErrorText();
  const { choice, save } = useChoice();
  const routes = useCatalog().data?.routes ?? [];
  const active = useActiveRequests();
  const subscribed = useIsFocused();
  const past = useInfiniteQuery({
    queryKey: ['requests', 'past'],
    queryFn: ({ pageParam }) =>
      api.call(
        requestListSchema,
        'GET',
        `/requests?scope=past${pageParam ? `&cursor=${pageParam}` : ''}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: ({ nextCursor }) => nextCursor,
    // прошлые сами не меняются: обновляем, когда человек открыл экран
    subscribed,
  });

  const header = <Header title={t.title} />;
  const error = active.error ?? past.error;
  const reload = async () => {
    await Promise.all([active.refetch(), past.refetch()]);
  };
  if (!active.data || !past.data)
    return (
      <Screen header={header}>
        {error ? (
          <LoadFailed error={error} onRetry={reload} />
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
  /** Маршрут мог закрыться: тогда повторять нечего. */
  const routeOf = ({ trip }: RequestView) =>
    trip
      ? routes.find(
          ({ from, to }) => from.cityId === trip.from.cityId && to.cityId === trip.to.cityId,
        )
      : undefined;
  const open = (id: string) => router.push({ pathname: '/request/[id]', params: { id } });

  return (
    <Screen header={header} banner={error && <Banner text={errorText(error)} />}>
      {ahead.length === 0 && before.length === 0 && (
        <EmptyState
          title={t.emptyTitle}
          text={t.emptyText}
          action={{ label: t.find, onPress: () => router.navigate('/') }}
        />
      )}
      {ahead.length > 0 && <Section title={t.active} />}
      {ahead.map((request) => (
        <TripItem key={request.id} request={request} onPress={() => open(request.id)} />
      ))}
      {before.length > 0 && <Section title={t.past} />}
      {before.map((request) => {
        const route = routeOf(request);
        return (
          <TripItem
            key={request.id}
            request={request}
            action={
              route && {
                label: t.repeat,
                onPress: () => {
                  save({ ...choice, routeId: route.id });
                  router.navigate('/');
                },
              }
            }
          />
        );
      })}
      {past.hasNextPage && (
        <Button
          variant="secondary"
          label={past.isFetchNextPageError ? load.retry : t.more}
          onPress={async () => {
            await past.fetchNextPage();
          }}
        />
      )}
    </Screen>
  );
}

const Section = ({ title }: { title: string }) => (
  <Txt variant="heading" accessibilityRole="header">
    {title}
  </Txt>
);

interface TripItemProps {
  request: RequestView;
  /** Нет: карточка не открывается. */
  onPress?: () => void;
  action?: { label: string; onPress: () => void };
}

const TONES: Record<RequestView['status'], Tone> = {
  searching: 'wait',
  grouped: 'wait',
  driver_found: 'ok',
  confirmed: 'ok',
  onboard: 'ok',
  completed: 'ok',
  cancelled_by_passenger: 'neutral',
  cancelled_by_service: 'neutral',
  no_show: 'error',
};

function TripItem({ request, onPress, action }: TripItemProps) {
  const { trips: t, search, cars, request: texts } = useMessages();
  const { language } = useLanguage();
  const { date } = useTexts();
  const timeText = useTimeText();
  const timeLeft = useTimeLeft();
  const { trip, status, wantedAt, window, price, rider } = request;
  const isWaiting = status === 'searching' || status === 'grouped';
  const statusText = isWaiting && trip?.status === 'full' ? t.full : t[status];
  const day = date(serviceDay(new Date(wantedAt)));
  const title = trip
    ? format(cars.routeDay, {
        route: format(search.route, { from: trip.from.city[language], to: trip.to.city[language] }),
        day,
      })
    : day;
  // отменил: время группы его уже не касается
  const time = timeText(
    status.startsWith('cancelled') || !trip
      ? tripMinutes({ departsAt: null, window })
      : timeLeft(trip),
  );
  const details = [
    time,
    price !== null && format(search.price, { sum: somoni(price) }),
    rider && `${texts.rider}: ${rider.name}`,
  ].filter((text) => typeof text === 'string');

  const card = (
    <Card>
      <Txt variant="heading">{title}</Txt>
      <View>
        {details.map((text) => (
          <Txt key={text}>{text}</Txt>
        ))}
      </View>
      <Tag label={statusText} tone={TONES[status]} />
      {action && <Button variant="secondary" {...action} />}
    </Card>
  );
  if (!onPress) return card;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, ...details, statusText].join(', ')}
      onPress={onPress}
      style={({ pressed }) => pressed && styles.pressed}
    >
      {card}
    </Pressable>
  );
}

const styles = StyleSheet.create({ pressed: { opacity: 0.8 } });
