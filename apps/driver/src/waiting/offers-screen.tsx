import { format } from '@taxi/i18n';
import { clock, LoadFailed, useErrorText } from '@taxi/mobile';
import { serviceDay } from '@taxi/shared';
import { Banner, EmptyState, Header, Screen, Skeleton, useMessages } from '@taxi/ui';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { z } from 'zod';
import { DriverClosed, isDriverClosed } from '../groups/closed';
import { useTrip } from '../trips/use-trips';
import { useOffers } from './use-waiting';
import { WaitingList } from './waiting-list';

/** «Нашли ещё»: кто из ждущих поместится в «Мою машину». */
export function OffersScreen() {
  const id = z.uuid().safeParse(useLocalSearchParams().id);
  if (!id.success) return <Redirect href="/trips" />;
  return <Offers id={id.data} />;
}

function Offers({ id }: { id: string }) {
  const { waiting: t, trip: texts } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const trip = useTrip(id).data;
  const { view, skip } = useOffers(id);
  const { data, error, refetch } = view;
  // «Моя машина» уже открыта под этим экраном
  const back = (tripId: string) =>
    router.dismissTo({ pathname: '/trip/[id]', params: { id: tripId } });
  const isClosed = isDriverClosed(error);
  return (
    <Screen
      header={
        <Header
          title={t.offersTitle}
          subtitle={trip && format(texts.departAt, { time: clock(trip.departsAt) })}
          onBack={() => back(id)}
        />
      }
      banner={data && error && !isClosed && <Banner text={errorText(error)} />}
    >
      {isClosed ? (
        <DriverClosed error={error} />
      ) : data && trip ? (
        <WaitingList
          riders={data.items}
          from={trip.from}
          date={serviceDay(new Date(trip.departsAt))}
          empty={<EmptyState title={t.offersEmpty} text={t.offersText} />}
          onRefresh={refetch}
          onTaken={back}
          onSkip={skip}
        />
      ) : error ? (
        <LoadFailed
          error={error}
          onRetry={async () => {
            await refetch();
          }}
        />
      ) : (
        <Skeleton height={220} />
      )}
    </Screen>
  );
}
