import { format } from '@taxi/i18n';
import { LoadFailed, useApi, useErrorText } from '@taxi/mobile';
import {
  CAR_SEATS,
  type NowResult,
  nowQuerySchema,
  nowResultSchema,
  priceRange,
  routeSeatPrices,
  serviceDay,
  somoni,
} from '@taxi/shared';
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
import { useQuery } from '@tanstack/react-query';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { CarCard } from './car-card';
import { tripMinutes, useTimeText } from './trip-time';
import { useCatalog, useTexts } from './use-catalog';
import { useLive, withClock } from './use-live';
import { useNow } from './use-now';

const MINUTE_MS = 60_000;

/** Экран 2б, TIME-8. */
export function NowScreen() {
  const params = nowQuerySchema.safeParse(useLocalSearchParams());
  // ссылка без маршрута: выбрать его можно на первом экране
  if (!params.success) return <Redirect href="/" />;
  return <NowCars {...params.data} />;
}

function NowCars({ routeId, seats }: { routeId: string; seats: number }) {
  const { now: t } = useMessages();
  const api = useApi();
  const router = useRouter();
  const texts = useTexts();
  const errorText = useErrorText();
  const catalog = useCatalog();
  const route = catalog.data?.routes.find(({ id }) => id === routeId);
  const queryKey = ['now', routeId, seats];
  const today = serviceDay(new Date());
  const cars = useQuery({
    queryKey,
    queryFn: async () =>
      withClock(
        await api.call(nowResultSchema, 'GET', `/trips/now?routeId=${routeId}&seats=${seats}`),
      ),
    ...useLive({ kind: 'cars', routeId, date: today }, queryKey),
  });

  const wish = (count: number) =>
    router.push({ pathname: '/wish', params: { routeId, seats: count, isUrgent: 'true' } });

  return (
    <Screen
      header={
        <Header title={t.title} subtitle={route && texts.route(route)} onBack={router.back} />
      }
      banner={cars.data && cars.error && <Banner text={errorText(cars.error)} />}
      footer={
        <BottomBar>
          {route && (
            <Button
              variant="secondary"
              label={format(t.takeCar, {
                sum: somoni(priceRange(routeSeatPrices(route), CAR_SEATS).high),
              })}
              onPress={() => wish(CAR_SEATS)}
            />
          )}
          <Button label={t.urgent} onPress={() => wish(seats)} />
        </BottomBar>
      }
    >
      {cars.data ? (
        <CarList
          {...cars.data}
          seats={seats}
          onPress={(id) =>
            router.push({ pathname: '/trip/[id]/seat', params: { id, routeId, seats } })
          }
        />
      ) : cars.error ? (
        <LoadFailed
          error={cars.error}
          onRetry={async () => {
            await cars.refetch();
          }}
        />
      ) : (
        <>
          <Skeleton height={190} />
          <Skeleton height={190} />
        </>
      )}
    </Screen>
  );
}

interface CarListProps {
  items: NowResult['items'];
  /** На сколько часы сервера впереди часов телефона, мс. */
  clockOffset: number;
  seats: number;
  onPress: (tripId: string) => void;
}

function CarList({ items, clockOffset, seats, onPress }: CarListProps) {
  const { now: t, trip } = useMessages();
  const timeText = useTimeText();
  const now = useNow().getTime() + clockOffset;
  // пока экран открыт, машина могла уехать
  const waiting = items
    .map((car) => ({ car, left: Math.floor((Date.parse(car.departsAt) - now) / MINUTE_MS) }))
    .filter(({ left }) => left >= 0);
  if (waiting.length === 0) return <EmptyState title={t.emptyTitle} text={t.emptyText} />;
  return waiting.map(({ car: { id, departsAt, driver, seats: carSeats }, left }) => (
    <CarCard
      key={id}
      title={
        left < 60
          ? format(t.inMinutes, { minutes: left })
          : format(t.inHours, { hours: Math.floor(left / 60), minutes: left % 60 })
      }
      subtitle={timeText(tripMinutes({ departsAt, window: { start: departsAt, end: departsAt } }))}
      tags={[
        {
          label: format(trip.free, {
            count: carSeats.filter(({ status }) => status === 'free' || status === 'mine').length,
          }),
          tone: 'ok',
        },
      ]}
      driver={driver}
      seats={carSeats}
      count={seats}
      onPress={() => onPress(id)}
    />
  ));
}
