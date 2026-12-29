import { useLocalSearchParams, Redirect } from 'expo-router';
import { Skeleton, Screen, Header, useMessages } from '@taxi/ui';
import { CAR_SEATS, shiftSchema, type TripCard, timeOfDaySchema } from '@taxi/shared';
import { LoadFailed, ApiFailure } from '@taxi/mobile';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { z } from 'zod';
import { ClosedTrip, FullTrip } from './other-cars';
import { SeatForm } from './seat-form';
import { useTripSeats } from './use-trip-seats';

const paramsSchema = z.object({
  id: z.uuid(),
  routeId: z.uuid(),
  /** Сколько мест искал. */
  seats: z.coerce.number().int().min(1).max(CAR_SEATS),
  /** Нет: пришёл из «Сейчас». */
  date: z.iso.date().optional(),
  time: timeOfDaySchema.optional(),
  shift: shiftSchema.optional(),
});
export type SeatParams = z.infer<typeof paramsSchema>;

/** Экраны 4а и 4б. */
export function SeatScreen() {
  const params = paramsSchema.safeParse(useLocalSearchParams());
  if (!params.success) return <Redirect href="/" />;
  // другая машина: выбор и время начинаем заново
  return <TripSeats key={params.data.id} params={params.data} />;
}

function TripSeats({ params }: { params: SeatParams }) {
  const { seat: t } = useMessages();
  const router = useRouter();
  const trip = useTripSeats(params.id);
  const [others, setOthers] = useState<TripCard[] | null>(null);
  const [closed, setClosed] = useState(false);
  const { data, error, refetch } = trip.view;

  if (others) return <FullTrip params={params} items={others} />;
  // SEAT-15: пока человек смотрел, машина уехала или началась посадка
  if (closed || (error instanceof ApiFailure && error.code === 'NOT_FOUND')) return <ClosedTrip />;
  if (data)
    return (
      <SeatForm
        params={params}
        trip={trip}
        data={data}
        onFull={setOthers}
        onClosed={() => setClosed(true)}
      />
    );
  return (
    <Screen header={<Header title={t.title} onBack={router.back} />}>
      {error ? (
        <LoadFailed
          error={error}
          onRetry={async () => {
            await refetch();
          }}
        />
      ) : (
        <>
          <Skeleton height={90} />
          <Skeleton height={230} />
          <Skeleton height={150} />
        </>
      )}
    </Screen>
  );
}
