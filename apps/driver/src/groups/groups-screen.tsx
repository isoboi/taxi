import { LoadFailed, RouteCard, useErrorText, useNow } from '@taxi/mobile';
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
  Button,
  Card,
  EmptyState,
  Header,
  Screen,
  Segmented,
  Skeleton,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { z } from 'zod';
import { useRequests } from '../waiting/use-waiting';
import { WaitingList } from '../waiting/waiting-list';
import { CatalogGate } from './catalog-gate';
import { DriverClosed, isDriverClosed } from './closed';
import { DayCard } from './day-card';
import { GroupCardView } from './group-card';
import { useGone, useGroups } from './use-groups';

/** «Взять ещё из заявок» открывает тот же маршрут и день, что у «Моей машины». */
const paramsSchema = z.object({
  tab: z.enum(['groups', 'requests']).catch('groups'),
  routeId: z.string().optional().catch(undefined),
  date: z.iso.date().optional().catch(undefined),
  /** Каждый раз новый: та же ссылка второй раз тоже должна сработать. */
  at: z.string().optional().catch(undefined),
});
type Params = z.infer<typeof paramsSchema>;

/** 2а. Группы и 2б. Заявки. */
export function GroupsScreen() {
  const { groups: t } = useMessages();
  const params = paramsSchema.parse(useLocalSearchParams());
  return (
    <CatalogGate header={<Header large title={t.title} />}>
      {({ config, routes, first }) => (
        <Feed key={params.at} config={config} routes={routes} first={first} params={params} />
      )}
    </CatalogGate>
  );
}

interface FeedProps {
  config: AppConfig;
  routes: Route[];
  first: Route;
  params: Params;
}

function Feed({ config, routes, first: firstRoute, params }: FeedProps) {
  const { groups: t, waiting, own } = useMessages();
  const router = useRouter();
  const now = useNow();
  const [routeId, setRouteId] = useState(params.routeId);
  /** 'today', 'tomorrow' или дата. Не выбирал: первый возможный день. */
  const [day, setDay] = useState<string | undefined>(params.date);
  const [tab, setTab] = useState(params.tab);
  const route = routes.find(({ id }) => id === routeId) ?? firstRoute;
  const today = serviceDay(now);
  const tomorrow = addDays(today, 1);
  // выезды на сегодня кончились
  const hasToday = serviceMinutes(now) < toMinutes(config.dayEnd);
  const first = hasToday ? today : tomorrow;
  // выбранный день мог пройти, пока приложение открыто
  const wanted = day === 'today' ? today : day === 'tomorrow' ? tomorrow : day;
  const date = wanted && wanted > first ? wanted : first;
  const place = { route, date };
  const frame = (banner: ReactNode, list: ReactNode, isOpen: boolean) => (
    <Screen
      header={<Header large title={tab === 'groups' ? t.title : waiting.tab} />}
      banner={banner}
    >
      <RouteCard routes={routes} route={route} onChange={setRouteId} />
      <DayCard
        date={date}
        day={date === today ? 'today' : date === tomorrow ? 'tomorrow' : 'date'}
        hasToday={hasToday}
        first={first}
        last={addDays(today, config.bookingDaysAhead)}
        onChange={setDay}
      />
      <Segmented
        label={waiting.list}
        options={[
          { value: 'groups', label: waiting.groupsTab },
          { value: 'requests', label: waiting.tab },
        ]}
        value={tab}
        onChange={setTab}
      />
      {list}
      {isOpen && (
        <Card>
          <Txt variant="heading">{own.invite}</Txt>
          <Txt color="muted">{own.inviteText}</Txt>
          <Button
            variant="secondary"
            label={own.open}
            onPress={() => router.push({ pathname: '/own', params: { routeId: route.id, date } })}
          />
        </Card>
      )}
    </Screen>
  );
  return tab === 'groups' ? (
    <Groups key="groups" {...place} frame={frame} />
  ) : (
    <Requests key="requests" {...place} frame={frame} />
  );
}

interface TabProps {
  route: Route;
  date: string;
  frame: (banner: ReactNode, list: ReactNode, isOpen: boolean) => ReactNode;
}

function Groups({ route, date, frame }: TabProps) {
  const query = useGroups(route.id, date);
  const items = query.data?.items;
  return (
    <Loaded query={query} frame={frame}>
      {items && <List key={`${route.id} ${date}`} items={items} date={date} />}
    </Loaded>
  );
}

function Requests({ route, date, frame }: TabProps) {
  const { waiting: t } = useMessages();
  const router = useRouter();
  const query = useRequests(route.id, date);
  return (
    <Loaded query={query} frame={frame}>
      {query.data && (
        <WaitingList
          riders={query.data.items}
          from={route.from}
          date={date}
          empty={<EmptyState title={t.emptyTitle} text={t.emptyText} />}
          onRefresh={query.refetch}
          onTaken={(id) => router.push({ pathname: '/trip/[id]', params: { id } })}
        />
      )}
    </Loaded>
  );
}

interface LoadedProps extends Pick<TabProps, 'frame'> {
  query: { data: unknown; error: unknown; refetch: () => Promise<unknown> };
  children: ReactNode;
}

function Loaded({ query: { data, error, refetch }, frame, children }: LoadedProps) {
  const errorText = useErrorText();
  const isClosed = isDriverClosed(error);
  const list = isClosed ? (
    <DriverClosed error={error} />
  ) : data ? (
    children
  ) : error ? (
    <LoadFailed
      error={error}
      onRetry={async () => {
        await refetch();
      }}
    />
  ) : (
    <>
      <Skeleton height={190} />
      <Skeleton height={190} />
    </>
  );
  const isStale = Boolean(data && error && !isClosed);
  return frame(isStale && <Banner text={errorText(error)} />, list, Boolean(data) && !isClosed);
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
