import { format } from '@taxi/i18n';
import { LoadFailed, useApi, useConfig, useErrorText } from '@taxi/mobile';
import {
  searchQuerySchema,
  type SearchResult,
  searchResultSchema,
  toMinutes,
  toTime,
  windowFor,
} from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  EmptyState,
  Header,
  Screen,
  Skeleton,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useQuery } from '@tanstack/react-query';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { z } from 'zod';
import { TripCardView } from './car-card';
import { useCatalog, useTexts } from './use-catalog';
import { useLive } from './use-live';

const paramsSchema = searchQuerySchema.omit({ outside: true });
type Params = z.infer<typeof paramsSchema>;

/** Экран 3. */
export function CarsScreen() {
  const params = paramsSchema.safeParse(useLocalSearchParams());
  // ссылка без выбора: сделать его можно на первом экране
  if (!params.success) return <Redirect href="/" />;
  return <Cars {...params.data} />;
}

function useSearch(params: Params, outside: boolean, enabled = true) {
  const api = useApi();
  const { routeId, date, time, shift, seats } = params;
  const query = `routeId=${routeId}&date=${date}&time=${time}&shift=${shift}&seats=${seats}`;
  const queryKey = ['search', query, outside];
  return useQuery({
    queryKey,
    queryFn: () =>
      api.call(
        searchResultSchema,
        'GET',
        `/trips/search?${query}${outside ? '&outside=true' : ''}`,
      ),
    enabled,
    ...useLive({ kind: 'cars', routeId, date }, queryKey),
  });
}

function Cars(params: Params) {
  const { cars: t } = useMessages();
  const router = useRouter();
  const texts = useTexts();
  const errorText = useErrorText();
  const config = useConfig().data;
  const route = useCatalog().data?.routes.find(({ id }) => id === params.routeId);
  const [showLater, setShowLater] = useState(false);
  const cars = useSearch(params, false);
  const later = useSearch(params, true, showLater);

  // «Любое» и так до конца дня: позже ничего нет
  let lastTime: string | undefined;
  if (config) {
    const [dayStart, dayEnd] = [toMinutes(config.dayStart), toMinutes(config.dayEnd)];
    const { end } = windowFor(toMinutes(params.time), params.shift, dayStart, dayEnd);
    if (end < dayEnd) lastTime = toTime(end);
  }

  const list = (items: SearchResult['items']) =>
    items.map((trip) => (
      <TripCardView
        key={trip.id}
        trip={trip}
        count={params.seats}
        onPress={() =>
          router.push({ pathname: '/trip/[id]/seat', params: { id: trip.id, ...params } })
        }
      />
    ));
  const failed = (query: typeof cars) => (
    <LoadFailed
      error={query.error}
      onRetry={async () => {
        await query.refetch();
      }}
    />
  );
  const error = (cars.data && cars.error) ?? (later.data && later.error);

  return (
    <Screen
      header={
        <Header
          title={t.title}
          subtitle={
            route && format(t.routeDay, { route: texts.route(route), day: texts.date(params.date) })
          }
          onBack={router.back}
        />
      }
      banner={error && <Banner text={errorText(error)} />}
      footer={
        <BottomBar>
          <Button label={t.wish} onPress={() => router.push({ pathname: '/wish', params })} />
        </BottomBar>
      }
    >
      {cars.data ? (
        cars.data.items.length > 0 ? (
          list(cars.data.items)
        ) : (
          <EmptyState title={t.emptyTitle} text={t.emptyText} />
        )
      ) : cars.error ? (
        failed(cars)
      ) : (
        <>
          <Skeleton height={190} />
          <Skeleton height={190} />
        </>
      )}
      {cars.data && lastTime && !showLater && (
        <Button
          variant="secondary"
          label={format(t.showLater, { time: lastTime })}
          onPress={() => setShowLater(true)}
        />
      )}
      {showLater && lastTime && (
        <>
          {later.data && later.data.items.length === 0 ? (
            <Txt color="muted" center>
              {format(t.noLater, { time: lastTime })}
            </Txt>
          ) : (
            <Txt variant="heading" accessibilityRole="header">
              {format(t.later, { time: lastTime })}
            </Txt>
          )}
          {later.data ? (
            list(later.data.items)
          ) : later.error ? (
            failed(later)
          ) : (
            <Skeleton height={190} />
          )}
        </>
      )}
    </Screen>
  );
}
