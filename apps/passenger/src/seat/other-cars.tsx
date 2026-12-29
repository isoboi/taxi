import type { TripCard } from '@taxi/shared';
import { BottomBar, Button, EmptyState, Header, Screen, Txt, useMessages } from '@taxi/ui';
import { useRouter } from 'expo-router';
import { TripCardView } from '../search/car-card';
import type { SeatParams } from './seat-screen';

/** «Мест больше нет», SEAT-17. */
export function FullTrip({ params, items }: { params: SeatParams; items: TripCard[] }) {
  const { seat: t, cars } = useMessages();
  const router = useRouter();
  const { routeId, seats, date, time, shift } = params;
  const search = { routeId, seats, ...(time && { date, time, shift }) };
  const wish = () =>
    router.push({
      pathname: '/wish',
      params: time ? search : { ...search, isUrgent: 'true' },
    });
  return (
    <Screen
      header={<Header title={t.full} onBack={router.back} />}
      footer={
        <BottomBar>
          <Button label={cars.wish} onPress={wish} />
        </BottomBar>
      }
    >
      <Txt>{items.length > 0 ? t.fullText : t.fullEmpty}</Txt>
      {items.map((trip) => (
        <TripCardView
          key={trip.id}
          trip={trip}
          count={params.seats}
          // не push: возвращаться к полной машине незачем
          onPress={() =>
            router.replace({ pathname: '/trip/[id]/seat', params: { ...search, id: trip.id } })
          }
        />
      ))}
    </Screen>
  );
}

export function ClosedTrip() {
  const { seat: t } = useMessages();
  const router = useRouter();
  return (
    <Screen header={<Header title={t.title} onBack={router.back} />}>
      <EmptyState title={t.closed} action={{ label: t.otherCar, onPress: router.back }} />
    </Screen>
  );
}
