import { ApiFailure, LoadFailed, useErrorText } from '@taxi/mobile';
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
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { z } from 'zod';
import { Booked } from './booked';
import { Gathering } from './gathering';
import { Searching } from './searching';
import { useRequest } from './use-request';

const paramsSchema = z.object({ id: z.uuid() });

/** Один путь для всей поездки: что показать, решает статус с сервера. */
export function RequestScreen() {
  const params = paramsSchema.safeParse(useLocalSearchParams());
  if (!params.success) return <Redirect href="/trips" />;
  return <RequestById key={params.data.id} id={params.data.id} />;
}

function RequestById({ id }: { id: string }) {
  const { request: t, trips } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const actions = useRequest(id);
  const { data, error, refetch } = actions.view;
  const toTrips = () => router.dismissTo('/trips');
  const isOffline = error instanceof ApiFailure && error.code === 'OFFLINE';

  if (!data)
    return (
      <Screen header={<Header title={trips.title} onBack={toTrips} />}>
        {error ? (
          <LoadFailed
            error={error}
            onRetry={async () => {
              await refetch();
            }}
          />
        ) : (
          <>
            <Skeleton height={120} />
            <Skeleton height={220} />
          </>
        )}
      </Screen>
    );

  const banner = error && <Banner text={errorText(error)} />;
  const shared = { request: data, actions, isOffline, banner, onBack: toTrips };
  switch (data.status) {
    case 'searching':
    case 'grouped':
      return data.trip?.status === 'full' ? <Searching {...shared} /> : <Gathering {...shared} />;
    case 'driver_found':
    case 'confirmed':
    case 'onboard':
    case 'completed':
      return <Booked {...shared} />;
    case 'cancelled_by_passenger':
    case 'cancelled_by_service':
    case 'no_show':
      return (
        <Screen
          header={<Header title={t.closedTitle} onBack={toTrips} />}
          banner={banner}
          footer={
            <BottomBar>
              <Button label={trips.find} onPress={() => router.dismissTo('/')} />
            </BottomBar>
          }
        >
          <EmptyState title={trips[data.status]} />
        </Screen>
      );
  }
}
