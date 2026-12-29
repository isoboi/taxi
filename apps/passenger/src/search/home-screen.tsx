import { format } from '@taxi/i18n';
import { LoadFailed, useConfig, useErrorText } from '@taxi/mobile';
import {
  type AppConfig,
  CAR_SEATS,
  type Route,
  routeSeatPrices,
  type Shift,
  toMinutes,
  toTime,
} from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  EmptyState,
  fontStyle,
  Header,
  Screen,
  Segmented,
  Skeleton,
  Stepper,
  TimeScale,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { useCalendar } from './calendar';
import { type Choice, type Plan, planFor } from './plan';
import { RouteCard } from './route-card';
import { useCatalog, useTexts } from './use-catalog';
import { useChoice } from './use-choice';
import { useNow } from './use-now';

/** С чего начинает новый человек. */
const START = { day: 'today', time: toMinutes('09:00'), shift: 'min60', seats: 1 } as const;

/** Экран 2а. */
export function HomeScreen() {
  const { search: t, load } = useMessages();
  const config = useConfig();
  const catalog = useCatalog();
  const errorText = useErrorText();
  const { choice, ready, save } = useChoice();

  const header = <Header large title={t.title} />;
  const error = config.error ?? catalog.error;
  const retry = async () => {
    await Promise.all([config.refetch(), catalog.refetch()]);
  };
  if (config.data && catalog.data && ready) {
    const { routes } = catalog.data;
    const route = routes.find(({ id }) => id === choice.routeId) ?? routes[0];
    if (!route)
      return (
        <Screen header={header}>
          <EmptyState title={t.noRoutes} action={{ label: load.retry, onPress: retry }} />
        </Screen>
      );
    return (
      <SearchForm
        header={header}
        banner={error && <Banner text={errorText(error)} />}
        config={config.data}
        routes={routes}
        route={route}
        choice={{ ...START, ...choice, routeId: route.id }}
        onChange={save}
      />
    );
  }
  return (
    <Screen header={header}>
      {error ? (
        <LoadFailed error={error} onRetry={retry} />
      ) : (
        <>
          <Skeleton height={148} />
          <Skeleton height={340} />
          <Skeleton height={112} />
        </>
      )}
    </Screen>
  );
}

interface SearchFormProps {
  header: ReactNode;
  banner: ReactNode;
  config: AppConfig;
  routes: Route[];
  route: Route;
  choice: Choice;
  onChange: (choice: Choice) => void;
}

function SearchForm({ header, banner, config, routes, route, choice, onChange }: SearchFormProps) {
  const { search: t } = useMessages();
  const router = useRouter();
  const texts = useTexts();
  const plan = planFor(choice, config, useNow());
  const change = (part: Partial<Choice>) => onChange({ ...choice, ...part });
  const calendar = useCalendar({
    value: plan.date,
    first: plan.firstDate,
    last: plan.lastDate,
    onPick: (day) => change({ day }),
  });

  const { seats, shift } = choice;
  const isWholeCar = seats === CAR_SEATS;
  const [from, to] = [toTime(plan.window.start), toTime(plan.window.end)];

  const chooseDay = (day: 'now' | Plan['day']) => {
    if (day === 'now') router.push({ pathname: '/now', params: { routeId: route.id, seats } });
    else if (day === 'date') calendar.open();
    else change({ day });
  };
  const find = () =>
    router.push({
      // вся машина: попутчиков искать незачем, сразу своя заявка
      pathname: isWholeCar ? '/wish' : '/cars',
      params: { routeId: route.id, date: plan.date, time: toTime(plan.time), shift, seats },
    });

  return (
    <Screen
      header={header}
      banner={banner}
      footer={
        <BottomBar
          aboveTabs
          caption={isWholeCar ? t.wholeCar : `${t.seats}: ${seats}`}
          value={texts.price(routeSeatPrices(route), seats)}
        >
          <Button label={t.find} onPress={find} />
        </BottomBar>
      }
    >
      <RouteCard routes={routes} route={route} onChange={(routeId) => change({ routeId })} />
      <Card>
        <Segmented
          label={t.day}
          options={[
            { value: 'now', label: t.now },
            { value: 'today', label: t.today, disabled: !plan.hasToday },
            { value: 'tomorrow', label: t.tomorrow },
            { value: 'date', label: plan.day === 'date' ? texts.date(plan.date) : t.date },
          ]}
          value={plan.day}
          onChange={chooseDay}
        />
        <Stepper
          label={t.time}
          value={toTime(plan.time)}
          canLess={plan.time > plan.first}
          canMore={plan.time < plan.last}
          onLess={() => change({ time: plan.time - config.timeStepMin })}
          onMore={() => change({ time: plan.time + config.timeStepMin })}
        />
        <TimeScale
          start={config.dayStart}
          end={config.dayEnd}
          from={from}
          to={to}
          wish={toTime(plan.time)}
        />
        <Txt variant="label" color="muted">
          {t.shift}
        </Txt>
        <Segmented<Shift>
          label={t.shift}
          options={[
            { value: 'exact', label: t.exact },
            { value: 'min30', label: t.min30 },
            { value: 'min60', label: t.min60 },
            { value: 'any', label: t.any },
          ]}
          value={shift}
          onChange={(value) => change({ shift: value })}
        />
        <Txt variant="small">
          {from === to ? format(t.departAt, { time: from }) : format(t.departBetween, { from, to })}{' '}
          <Txt variant="small" style={{ fontFamily: fontStyle('heading').fontFamily }}>
            {t.wider}
          </Txt>
        </Txt>
      </Card>
      <Card>
        <Txt variant="label" color="muted">
          {t.seats}
        </Txt>
        <Segmented
          label={t.seats}
          options={Array.from({ length: CAR_SEATS }, (_, index) => {
            const value = String(index + 1);
            return { value, label: value };
          })}
          value={String(seats)}
          onChange={(value) => change({ seats: Number(value) })}
        />
      </Card>
      {calendar.element}
    </Screen>
  );
}
