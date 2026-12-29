import { format } from '@taxi/i18n';
import { ApiFailure, openMap, useConfig, useErrorText, useLanguage } from '@taxi/mobile';
import {
  areTogether,
  intersect,
  type SeatNo,
  seatViewSchema,
  serviceMinutes,
  somoni,
  type TakeSeats,
  toMinutes,
  toTime,
  type TripCard,
  tripFullDetailsSchema,
  type TripView,
  windowFor,
} from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  Countdown,
  Field,
  Header,
  PHONE_LENGTH,
  PhoneField,
  PlaceCard,
  Screen,
  SeatMap,
  Segmented,
  Sheet,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { z } from 'zod';
import { DriverLine } from '../search/car-card';
import { toSeat, tripMinutes, useTimeText } from '../search/trip-time';
import { useCatalog, useTexts } from '../search/use-catalog';
import type { SeatParams } from './seat-screen';
import { isHeld, type useTripSeats } from './use-trip-seats';

const MAX_NAME = 50;
type SeenTime = TakeSeats['seenTime'];
type TripTime = Pick<TripView, 'departsAt' | 'window'>;

const timeChangedSchema = z.object({
  window: z.object({ start: z.string(), end: z.string() }),
  departsAt: z.string().nullable(),
});
const busySchema = z.object({ busy: z.object({ start: z.string(), end: z.string() }) });
const seatsDetailsSchema = z.object({ seats: z.array(seatViewSchema) });

const toSeen = ({ departsAt, window }: TripTime): SeenTime =>
  departsAt ? { start: departsAt, end: departsAt } : window;
const clock = (at: string) => toTime(serviceMinutes(new Date(at)));

interface Notice {
  text: string;
  action?: { label: string; onPress: () => void };
}

interface SeatFormProps {
  params: SeatParams;
  trip: ReturnType<typeof useTripSeats>;
  data: TripView & { clockOffset: number };
  onFull: (others: TripCard[]) => void;
  onClosed: () => void;
}

export function SeatForm({ params, trip, data, onFull, onClosed }: SeatFormProps) {
  const { seat: t, trip: tripTexts, search: searchTexts, errors, gallery } = useMessages();
  const { language } = useLanguage();
  const router = useRouter();
  const texts = useTexts();
  const timeText = useTimeText();
  const errorText = useErrorText();
  const config = useConfig().data;
  const route = useCatalog().data?.routes.find(({ id }) => id === params.routeId);
  const { view, busy, hold, take, change, free } = trip;

  const [who, setWho] = useState<'me' | 'other'>('me');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  /** TIME-12: с каким временем человек согласен. Изменилось: спросим, а не запишем молча. */
  const [agreed, setAgreed] = useState(() => toSeen(data));
  const [newTime, setNewTime] = useState<TripTime | null>(null);
  /** Отправили, но ответа нет: место могло стать нашим, менять выбор нельзя. */
  const [unsent, setUnsent] = useState<TakeSeats | null>(null);

  const held = data.seats.filter(isHeld);
  const chosen = held.map(({ seatNo }) => seatNo);
  const offline = view.error instanceof ApiFailure && view.error.code === 'OFFLINE';
  const canChange = !busy && !offline && !unsent;

  // в списке человек видел время, общее для него и группы: здесь показываем то же
  const { time, shift } = params;
  const whole = tripMinutes(data);
  const wanted =
    config && time && shift
      ? windowFor(toMinutes(time), shift, toMinutes(config.dayStart), toMinutes(config.dayEnd))
      : whole;
  const shown = intersect(whole, wanted) ?? whole;

  const explain = async (error: unknown) => {
    if (!(error instanceof ApiFailure)) throw error;
    const { code, details } = error;
    switch (code) {
      case 'OFFLINE': {
        // дошёл ли запрос, неизвестно: спрашиваем, что на сервере сейчас
        const fresh = await view.refetch();
        if (!fresh.error) setNotice({ text: t.notSent });
        return fresh.data;
      }
      case 'SEAT_TAKEN': {
        const now = seatsDetailsSchema.safeParse(details);
        if (now.success) await change(now.data);
        return setNotice({ text: t.taken });
      }
      case 'TRIP_FULL': {
        const full = tripFullDetailsSchema.safeParse(details);
        return onFull(full.success ? full.data.alternatives : []);
      }
      case 'TRIP_CLOSED':
      case 'NOT_FOUND':
        return onClosed();
      case 'TRIP_TIME_CHANGED': {
        const next = timeChangedSchema.safeParse(details);
        if (next.success) return setNewTime(next.data);
        break;
      }
      case 'HOLD_EXPIRED':
        await free();
        void view.refetch();
        break;
      case 'TIME_CONFLICT': {
        const other = busySchema.safeParse(details);
        if (!other.success) break;
        const { start, end } = other.data.busy;
        const when = format(t.busy, { from: clock(start), to: clock(end) });
        return setNotice({ text: `${errors.TIME_CONFLICT}. ${when}` });
      }
      case 'TOO_MANY_REQUESTS_ACTIVE':
        return setNotice({
          text: errors[code],
          action: { label: t.openTrips, onPress: () => router.navigate('/trips') },
        });
      case 'PASSENGER_RESTRICTED': {
        const dispatcher = config?.dispatcherPhone;
        return setNotice({
          text: errors[code],
          ...(dispatcher && {
            action: {
              label: gallery.callDispatcher,
              onPress: () => void Linking.openURL(`tel:${dispatcher}`).catch(() => undefined),
            },
          }),
        });
      }
    }
    setNotice({ text: errorText(error) });
  };

  const press = async (seatNo: SeatNo) => {
    if (!canChange) return;
    setNotice(null);
    const next = chosen.includes(seatNo)
      ? chosen.filter((seat) => seat !== seatNo)
      : [...chosen, seatNo].sort((a, b) => a - b);
    await hold(next).catch(explain);
  };

  const send = async (body: TakeSeats) => {
    setNotice(null);
    try {
      const { requestId } = await take(body);
      router.replace({ pathname: '/request/[id]', params: { id: requestId } });
    } catch (error) {
      const fresh = await explain(error);
      const isLost = error instanceof ApiFailure && error.code === 'OFFLINE';
      // место всё ещё только держим, значит запрос не дошёл и выбор можно менять
      setUnsent(isLost && !fresh?.seats.some(isHeld) ? body : null);
    }
  };
  const body = (seenTime: SeenTime): TakeSeats => ({
    seats: chosen,
    seenTime,
    ...(time && shift && { search: { time, shift } }),
    ...(who === 'other' && { rider: { name: name.trim(), phone: `+992${phone}` } }),
  });

  const riderReady = who === 'me' || (name.trim() !== '' && phone.length === PHONE_LENGTH);
  const isFull = data.seats.every(({ status }) => status === 'taken');
  const seatsText = (count: number) => (count === 1 ? t.one : format(t.few, { count }));
  const { place } = data.from;
  const placeName = place.name[language];
  const sum = held.reduce((total, { price }) => total + price, 0);
  const shownNotice =
    notice ??
    (isFull && !unsent
      ? { text: t.full, action: { label: t.otherCar, onPress: router.back } }
      : null);

  return (
    <Screen
      header={
        <Header title={t.title} subtitle={route && texts.route(route)} onBack={router.back} />
      }
      banner={
        view.error ? (
          <Banner text={errorText(view.error)} />
        ) : (
          shownNotice && <Banner {...shownNotice} />
        )
      }
      footer={
        <BottomBar
          caption={format(t.count, { count: held.length })}
          value={held.length > 0 ? format(searchTexts.price, { sum: somoni(sum) }) : undefined}
        >
          {held.length > 0 && data.holdExpiresAt ? (
            <View style={styles.hold}>
              <Txt variant="small">{t.holding}</Txt>
              <Countdown
                variant="strong"
                until={new Date(data.holdExpiresAt)}
                serverOffset={data.clockOffset}
                onEnd={() => {
                  // ответ на «занять» ещё в пути: решит сервер
                  if (busy || unsent) return;
                  void free();
                  setNotice({ text: errors.HOLD_EXPIRED });
                }}
              />
            </View>
          ) : (
            !unsent && (
              <Txt variant="small" color="muted" center>
                {t.choose}
              </Txt>
            )
          )}
          <Button
            label={data.driver ? t.take : t.join}
            disabled={offline || (!unsent && (held.length === 0 || busy || !riderReady))}
            onPress={() => send(unsent ?? body(agreed))}
          />
        </BottomBar>
      }
    >
      <Card>
        <View>
          <Txt variant="title">{timeText(shown)}</Txt>
          {!data.departsAt && (
            <Txt variant="small" color="muted">
              {tripTexts.exactLater}
            </Txt>
          )}
        </View>
        {data.driver ? <DriverLine driver={data.driver} /> : <Txt>{tripTexts.noDriver}</Txt>}
      </Card>

      <SeatMap
        seats={data.seats.map((seat) => ({
          ...toSeat(seat),
          price: format(searchTexts.price, { sum: somoni(seat.price) }),
        }))}
        driver={data.driver?.name}
        onPress={(seatNo) => void press(seatNo)}
        canPress={({ seatNo, status }) =>
          canChange && (status === 'free' || chosen.includes(seatNo))
        }
      />
      {held.length === 2 && !areTogether(chosen) && <Banner tone="wait" text={t.apart} />}
      {held.length > 0 && held.length !== params.seats && (
        <Banner
          tone="wait"
          text={format(t.otherCount, { wanted: seatsText(params.seats), chosen: held.length })}
        />
      )}

      <Card>
        <Segmented
          label={t.who}
          options={[
            { value: 'me', label: t.me, disabled: unsent !== null },
            { value: 'other', label: t.other, disabled: unsent !== null },
          ]}
          value={who}
          onChange={setWho}
        />
        {who === 'other' && (
          <>
            <Field
              label={t.name}
              value={name}
              onChangeText={setName}
              maxLength={MAX_NAME}
              editable={!unsent}
              autoComplete="off"
            />
            <PhoneField
              label={t.phone}
              value={phone}
              onChange={setPhone}
              hint={t.smsHint}
              editable={!unsent}
            />
          </>
        )}
      </Card>

      <PlaceCard
        title={placeName}
        hint={data.arriveBy ? format(t.arriveBy, { time: clock(data.arriveBy) }) : undefined}
        onMap={() => void openMap(place, placeName)}
      />
      {/* PRICE-5 */}
      <Txt variant="small" color="muted" center>
        {t.fromHome}
      </Txt>

      <Sheet visible={newTime !== null} title={t.timeTitle} onClose={() => setNewTime(null)}>
        {newTime && (
          <>
            <Txt>{format(t.timeText, { time: timeText(tripMinutes(newTime)) })}</Txt>
            <Button
              label={t.timeOk}
              onPress={() => {
                const seen = toSeen(newTime);
                setAgreed(seen);
                setNewTime(null);
                return send(body(seen));
              }}
            />
            <Button
              variant="secondary"
              label={t.otherCar}
              onPress={() => {
                setNewTime(null);
                router.back();
              }}
            />
          </>
        )}
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  hold: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});
