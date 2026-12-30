import {
  LoadFailed,
  RouteCard,
  useCalendar,
  useCatalog,
  useConfig,
  useErrorText,
  useNow,
  useTexts,
} from '@taxi/mobile';
import {
  addDays,
  type AppConfig,
  type Route,
  serviceDay,
  serviceMinutes,
  toMinutes,
} from '@taxi/shared';
import {
  Banner,
  Card,
  EmptyState,
  Header,
  Screen,
  Segmented,
  Skeleton,
  useMessages,
} from '@taxi/ui';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { DriverClosed, isDriverClosed } from './closed';
import { GroupCardView } from './group-card';
import { useGone, useGroups } from './use-groups';

/** 2а. Группы. */
export function GroupsScreen() {
  const { groups: t, search, load } = useMessages();
  const config = useConfig();
  const catalog = useCatalog();
  const [routeId, setRouteId] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const header = <Header large title={t.title} />;
  const reload = async () => {
    await Promise.all([config.refetch(), catalog.refetch()]);
  };

  if (config.data && catalog.data) {
    const { routes } = catalog.data;
    const route = routes.find(({ id }) => id === routeId) ?? routes[0];
    if (route)
      return (
        <Groups
          config={config.data}
          routes={routes}
          route={route}
          onRoute={setRouteId}
          day={day}
          onDay={setDay}
        />
      );
    return (
      <Screen header={header}>
        <EmptyState title={search.noRoutes} action={{ label: load.retry, onPress: reload }} />
      </Screen>
    );
  }
  const error = config.error ?? catalog.error;
  return (
    <Screen header={header}>
      {error ? (
        <LoadFailed error={error} onRetry={reload} />
      ) : (
        <>
          <Skeleton height={148} />
          <Skeleton height={80} />
          <Skeleton height={190} />
        </>
      )}
    </Screen>
  );
}

interface GroupsProps {
  config: AppConfig;
  routes: Route[];
  route: Route;
  onRoute: (routeId: string) => void;
  /** 'today', 'tomorrow' или дата. null: ещё не выбирал. */
  day: string | null;
  onDay: (day: string) => void;
}

function Groups({ config, routes, route, onRoute, day, onDay }: GroupsProps) {
  const { groups: t, search } = useMessages();
  const texts = useTexts();
  const errorText = useErrorText();
  const now = useNow();
  const today = serviceDay(now);
  const tomorrow = addDays(today, 1);
  // выезды на сегодня кончились
  const hasToday = serviceMinutes(now) < toMinutes(config.dayEnd);
  const first = hasToday ? today : tomorrow;
  // выбранный день мог пройти, пока приложение открыто
  const wanted = day === 'today' ? today : day === 'tomorrow' ? tomorrow : day;
  const date = wanted && wanted > first ? wanted : first;
  const tab = date === today ? 'today' : date === tomorrow ? 'tomorrow' : 'date';
  const calendar = useCalendar({
    value: date,
    first,
    last: addDays(today, config.bookingDaysAhead),
    onPick: onDay,
  });
  const groups = useGroups(route.id, date);
  const isClosed = isDriverClosed(groups.error);

  return (
    <Screen
      header={<Header large title={t.title} />}
      banner={groups.data && groups.error && !isClosed && <Banner text={errorText(groups.error)} />}
    >
      <RouteCard routes={routes} route={route} onChange={onRoute} />
      <Card>
        <Segmented
          label={search.day}
          options={[
            { value: 'today', label: search.today, disabled: !hasToday },
            { value: 'tomorrow', label: search.tomorrow },
            { value: 'date', label: tab === 'date' ? texts.date(date) : search.date },
          ]}
          value={tab}
          onChange={(next) => (next === 'date' ? calendar.open() : onDay(next))}
        />
      </Card>
      {isClosed ? (
        <DriverClosed error={groups.error} />
      ) : groups.data ? (
        <List key={`${route.id} ${date}`} items={groups.data.items} date={date} />
      ) : groups.error ? (
        <LoadFailed
          error={groups.error}
          onRetry={async () => {
            await groups.refetch();
          }}
        />
      ) : (
        <>
          <Skeleton height={190} />
          <Skeleton height={190} />
        </>
      )}
      {calendar.element}
    </Screen>
  );
}

type Items = NonNullable<ReturnType<typeof useGroups>['data']>['items'];

function List({ items, date }: { items: Items; date: string }) {
  const { groups: t } = useMessages();
  const router = useRouter();
  const gone = useGone(items);
  const all = [
    ...items.map((group) => ({ group, isGone: false })),
    ...gone.map((group) => ({ group, isGone: true })),
  ].sort((a, b) => a.group.departsAt.localeCompare(b.group.departsAt));
  if (all.length === 0) return <EmptyState title={t.emptyTitle} text={t.emptyText} />;
  return all.map(({ group, isGone }) => (
    <GroupCardView
      key={group.id}
      group={group}
      date={date}
      isGone={isGone}
      onPress={() => router.push({ pathname: '/group/[id]', params: { id: group.id } })}
    />
  ));
}
