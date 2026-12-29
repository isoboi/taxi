import { format } from '@taxi/i18n';
import {
  ApiFailure,
  LoadFailed,
  useApi,
  useConfig,
  useErrorText,
  useRepeatKey,
} from '@taxi/mobile';
import {
  type AppConfig,
  CAR_SEATS,
  type CreateRequest,
  type FrontFallback,
  priceRange,
  requestViewSchema,
  type Route,
  routeSeatPrices,
  type SeatWish,
  serviceMinutes,
  shiftSchema,
  somoni,
  timeOfDaySchema,
  toMinutes,
  toTime,
} from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  Choices,
  Header,
  Screen,
  Segmented,
  Skeleton,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { z } from 'zod';
import { planFor } from '../search/plan';
import { useTimeText } from '../search/trip-time';
import { useCatalog, useTexts } from '../search/use-catalog';
import { useNow } from '../search/use-now';
import { RiderCard, useRider } from './rider-card';
import { useOpenRequest } from './use-open-request';
import { requestKey } from './use-request';
import { type Notice, useRefusal } from './use-refusal';

const base = z.object({
  routeId: z.uuid(),
  seats: z.coerce.number().int().min(1).max(CAR_SEATS),
});
const paramsSchema = z.union([
  base.extend({ date: z.iso.date(), time: timeOfDaySchema, shift: shiftSchema }),
  // TIME-8: у срочной заявки времени нет
  base.extend({ isUrgent: z.literal('true') }),
]);
type Params = z.infer<typeof paramsSchema>;

/** Экран 4в. */
export function WishScreen() {
  const params = paramsSchema.safeParse(useLocalSearchParams());
  const { wish: t } = useMessages();
  const router = useRouter();
  const config = useConfig();
  const catalog = useCatalog();
  if (!params.success) return <Redirect href="/" />;
  const route = catalog.data?.routes.find(({ id }) => id === params.data.routeId);
  if (config.data && route)
    return <WishForm params={params.data} config={config.data} route={route} />;
  // маршрут закрыли, пока человек выбирал
  if (config.data && catalog.data) return <Redirect href="/" />;
  const error = config.error ?? catalog.error;
  return (
    <Screen header={<Header title={t.title} onBack={router.back} />}>
      {error ? (
        <LoadFailed
          error={error}
          onRetry={async () => {
            await Promise.all([config.refetch(), catalog.refetch()]);
          }}
        />
      ) : (
        <>
          <Skeleton height={90} />
          <Skeleton height={260} />
        </>
      )}
    </Screen>
  );
}

interface WishFormProps {
  params: Params;
  config: AppConfig;
  route: Route;
}

function WishForm({ params, config, route }: WishFormProps) {
  const { wish: t, search, seat, cars } = useMessages();
  const router = useRouter();
  const api = useApi();
  const client = useQueryClient();
  const texts = useTexts();
  const timeText = useTimeText();
  const errorText = useErrorText();
  const refusal = useRefusal();
  const openRequest = useOpenRequest();
  const repeatable = useRepeatKey();
  const now = useNow();
  const form = useRider();
  const [seatWish, setSeatWish] = useState<SeatWish>(
    params.seats === CAR_SEATS ? 'whole_car' : 'any',
  );
  const [frontFallback, setFrontFallback] = useState<FrontFallback>('back');
  const [notice, setNotice] = useState<Notice | null>(null);
  /** Отправили, но ответа нет: заявка могла появиться, поэтому повторяем только её же. */
  const [unsent, setUnsent] = useState<CreateRequest | null>(null);

  const isWhole = seatWish === 'whole_car';
  // пришёл за целой машиной, а потом передумал: одно место
  const count = params.seats === CAR_SEATS ? 1 : params.seats;
  const seatsCount = isWhole ? CAR_SEATS : count;
  const prices = routeSeatPrices(route);
  const whole = priceRange(prices, CAR_SEATS).high;
  const { low, high } = priceRange(prices, count);
  const sum = (value: number) => format(search.price, { sum: somoni(value) });
  // цены мест сзади одинаковые, спереди одно место: дешевле всего все сзади, дороже с передним
  const [back, front] = route.priceFront >= route.priceBack ? [low, high] : [high, low];
  const notes: Record<SeatWish, string> = {
    front: sum(front),
    back: sum(back),
    any: texts.price(prices, count),
    whole_car: sum(whole),
  };

  const isUrgent = 'isUrgent' in params;
  const window = isUrgent
    ? null
    : planFor(
        { day: params.date, time: toMinutes(params.time), shift: params.shift, seats: seatsCount },
        config,
        now,
      ).window;
  const urgentTill = Math.min(
    serviceMinutes(now) + config.urgentBeforeMin,
    toMinutes(config.dayEnd),
  );

  const body = (): CreateRequest => {
    const common = {
      routeId: route.id,
      seatsCount,
      seatWish,
      frontFallback,
      ...(form.rider && { rider: form.rider }),
    };
    if (isUrgent) return { ...common, isUrgent: true };
    const { date, time, shift } = params;
    return { ...common, isUrgent: false, date, time, shift };
  };
  const send = async () => {
    const request = unsent ?? body();
    setNotice(null);
    try {
      const view = await repeatable(request, (key) =>
        api.call(requestViewSchema, 'POST', '/requests', request, key),
      );
      client.setQueryData(requestKey(view.id), view);
      openRequest(view.id);
    } catch (error) {
      const isLost = error instanceof ApiFailure && error.code === 'OFFLINE';
      setUnsent(isLost ? request : null);
      setNotice(isLost ? { text: errorText(error) } : refusal(error));
    }
  };

  return (
    <Screen
      header={
        <Header
          title={t.title}
          subtitle={
            isUrgent
              ? texts.route(route)
              : format(cars.routeDay, { route: texts.route(route), day: texts.date(params.date) })
          }
          onBack={router.back}
        />
      }
      banner={notice && <Banner {...notice} />}
      footer={
        <BottomBar
          caption={isWhole ? search.wholeCar : format(seat.count, { count: seatsCount })}
          value={notes[seatWish]}
        >
          <Button label={t.send} disabled={!unsent && !form.ready} onPress={send} />
        </BottomBar>
      }
    >
      <Card>
        <Txt variant="title">{window ? timeText(window) : t.urgent}</Txt>
        <Txt variant="small" color="muted">
          {window ? search.wider : format(t.urgentTill, { time: toTime(urgentTill) })}
        </Txt>
      </Card>
      {/* пока ответа нет, выбор не меняем */}
      <Card>
        <Txt variant="label" color="muted">
          {t.place}
        </Txt>
        <Choices<SeatWish>
          label={t.place}
          disabled={unsent !== null}
          options={[
            { value: 'front', label: t.front, note: notes.front },
            { value: 'back', label: t.back, note: notes.back },
            { value: 'any', label: t.any, note: notes.any },
            { value: 'whole_car', label: t.whole, note: notes.whole_car },
          ]}
          value={seatWish}
          onChange={setSeatWish}
        />
        {/* SEAT-9 */}
        {seatWish === 'front' && (
          <>
            <Txt variant="label" color="muted">
              {t.ifTaken}
            </Txt>
            <Segmented<FrontFallback>
              label={t.ifTaken}
              options={[
                { value: 'back', label: t.sitBack, disabled: unsent !== null },
                { value: 'wait_front', label: t.waitFront, disabled: unsent !== null },
              ]}
              value={frontFallback}
              onChange={setFrontFallback}
            />
          </>
        )}
      </Card>
      <RiderCard form={form} locked={unsent !== null} />
    </Screen>
  );
}
