import { LoadFailed, useApi, useErrorText, useLanguage } from '@taxi/mobile';
import { requestViewSchema, somoni } from '@taxi/shared';
import { format } from '@taxi/i18n';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  Header,
  Row,
  Screen,
  Skeleton,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { tripMinutes, useTimeText } from '../search/trip-time';
import { useLive } from '../search/use-live';

/** Временно вместо экранов 5–9 (T-209, T-306): показывает, что место занято. */
export function BookedScreen() {
  const { booked: t, ui, search } = useMessages();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { language } = useLanguage();
  const router = useRouter();
  const api = useApi();
  const timeText = useTimeText();
  const errorText = useErrorText();
  const request = useQuery({
    queryKey: ['request', id],
    queryFn: () => api.call(requestViewSchema, 'GET', `/requests/${id}`),
    ...useLive(),
  });
  const { data, error, refetch } = request;
  const home = () => router.dismissTo('/');
  const seatNames = { 1: ui.seat1, 2: ui.seat2, 3: ui.seat3, 4: ui.seat4 };
  return (
    <Screen
      header={<Header title={t.title} onBack={home} />}
      banner={data && error && <Banner text={errorText(error)} />}
      footer={
        <BottomBar>
          <Button label={t.home} onPress={home} />
        </BottomBar>
      }
    >
      {data ? (
        <Card>
          {data.trip && <Row label={t.time} value={timeText(tripMinutes(data.trip))} />}
          <Row label={t.seats} value={data.seats.map((seatNo) => seatNames[seatNo]).join(', ')} />
          {data.trip && <Row label={t.place} value={data.trip.from.place.name[language]} />}
          {data.price !== null && (
            <Row label={t.sum} value={format(search.price, { sum: somoni(data.price) })} />
          )}
          <Txt variant="small" color="muted">
            {t.next}
          </Txt>
        </Card>
      ) : error ? (
        <LoadFailed
          error={error}
          onRetry={async () => {
            await refetch();
          }}
        />
      ) : (
        <Skeleton height={200} />
      )}
    </Screen>
  );
}
