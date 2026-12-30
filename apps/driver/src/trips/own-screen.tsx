import { format } from '@taxi/i18n';
import { ApiFailure, planFor, useErrorText, useNow, useTexts } from '@taxi/mobile';
import {
  type AppConfig,
  CAR_SEATS,
  type DriverWait,
  type Route,
  type SeatNo,
  toMinutes,
  toTime,
  waitWindow,
} from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  Header,
  Screen,
  Segmented,
  SeatMap,
  Stepper,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { z } from 'zod';
import { CatalogGate } from '../groups/catalog-gate';
import { DriverClosed, isDriverClosed } from '../groups/closed';
import { DayCard } from '../groups/day-card';
import { useTimeOn } from '../groups/parts';
import { useCreateCar } from './use-trips';

const paramsSchema = z.object({
  routeId: z.string().optional().catch(undefined),
  date: z.iso.date().optional().catch(undefined),
});

/** «Свои пассажиры»: с водителем уже едут люди, остальных найдём мы (DRV-7). */
export function OwnScreen() {
  const { own: t } = useMessages();
  const router = useRouter();
  const { routeId, date } = paramsSchema.parse(useLocalSearchParams());
  const back = () => router.dismissTo('/');
  return (
    <CatalogGate header={<Header title={t.title} onBack={back} />}>
      {({ config, routes, first }) => (
        <Form
          config={config}
          route={routes.find(({ id }) => id === routeId) ?? first}
          date={date}
          onBack={back}
        />
      )}
    </CatalogGate>
  );
}

const SEATS: SeatNo[] = [1, 2, 3, 4];

interface FormProps {
  config: AppConfig;
  route: Route;
  date: string | undefined;
  onBack: () => void;
}

function Form({ config, route, date, onBack }: FormProps) {
  const { own: t, car, search, groups } = useMessages();
  const router = useRouter();
  const texts = useTexts();
  const errorText = useErrorText();
  const create = useCreateCar();
  const now = useNow();
  const [day, setDay] = useState(date ?? 'today');
  const [seats, setSeats] = useState<SeatNo[]>([]);
  const [wait, setWait] = useState<DriverWait>('min30');
  /** Не выбирал: первое возможное время. */
  const [time, setTime] = useState(0);
  const [error, setError] = useState<unknown>(null);
  // DRV-18: выложить можно не позже чем за min_lead_min
  const plan = planFor({ day, time, shift: 'exact', seats: 1 }, config, now, config.minLeadMin);
  const timeOn = useTimeOn(plan.date);
  const window = waitWindow(plan.time, wait, toMinutes(config.dayEnd));
  const [from, to] = [toTime(window.start), toTime(window.end)];
  const free = CAR_SEATS - seats.length;
  const find = { 1: t.find1, 2: t.find2, 3: t.find3 }[free];

  const change =
    <Value,>(set: (value: Value) => void) =>
    (value: Value) => {
      setError(null);
      set(value);
    };
  const press = async () => {
    setError(null);
    try {
      const id = await create({
        routeId: route.id,
        date: plan.date,
        time: toTime(plan.time),
        wait,
        ownSeats: seats,
      });
      router.replace({ pathname: '/trip/[id]', params: { id } });
    } catch (failure) {
      setError(failure);
    }
  };
  const problem = () => {
    const freeFrom = error instanceof ApiFailure ? error.details.freeFrom : null;
    return error instanceof ApiFailure &&
      error.code === 'TIME_CONFLICT' &&
      typeof freeFrom === 'string'
      ? format(groups.conflict, { time: timeOn(freeFrom) })
      : errorText(error);
  };

  const header = <Header title={t.title} subtitle={texts.route(route)} onBack={onBack} />;
  if (isDriverClosed(error))
    return (
      <Screen header={header}>
        <DriverClosed error={error} />
      </Screen>
    );
  return (
    <Screen
      header={header}
      banner={error !== null && <Banner text={problem()} />}
      footer={
        <BottomBar>
          <Button label={find ?? t.mark} disabled={!find} onPress={press} />
        </BottomBar>
      }
    >
      <Txt>{t.seats}</Txt>
      <SeatMap
        driver={car.you}
        seats={SEATS.map((seatNo) =>
          seats.includes(seatNo)
            ? { seatNo, status: 'own', caption: car.own }
            : { seatNo, status: 'free' },
        )}
        // одно место точно остаётся для поиска
        canPress={({ status }) => status === 'own' || free > 1}
        onPress={(seatNo) =>
          change(setSeats)(
            seats.includes(seatNo)
              ? seats.filter((seat) => seat !== seatNo)
              : [...seats, seatNo].sort((a, b) => a - b),
          )
        }
      />
      <DayCard
        date={plan.date}
        day={plan.day}
        hasToday={plan.hasToday}
        first={plan.firstDate}
        last={plan.lastDate}
        onChange={change(setDay)}
      />
      <Card>
        <Stepper
          label={car.time}
          value={toTime(plan.time)}
          canLess={plan.time > plan.first}
          canMore={plan.time < plan.last}
          onLess={() => change(setTime)(plan.time - config.timeStepMin)}
          onMore={() => change(setTime)(plan.time + config.timeStepMin)}
        />
        <Txt variant="label" color="muted">
          {t.wait}
        </Txt>
        <Segmented<DriverWait>
          label={t.wait}
          options={[
            { value: 'none', label: t.none },
            { value: 'min30', label: search.min30 },
            { value: 'min60', label: search.min60 },
            { value: 'until_full', label: t.until_full },
          ]}
          value={wait}
          onChange={change(setWait)}
        />
        <Txt variant="small">
          {from === to ? format(t.leaves, { time: from }) : format(t.between, { from, to })}
        </Txt>
      </Card>
      <Txt variant="small" color="muted">
        {t.price}
      </Txt>
    </Screen>
  );
}
