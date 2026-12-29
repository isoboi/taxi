import { BottomBar, Button, Card, Header, Row, Screen, Txt, useMessages } from '@taxi/ui';
import { DriverLine } from '../search/car-card';
import { tripMinutes, useTimeText } from '../search/trip-time';
import { MeetingPlace, SeatRows, type StageProps } from './parts';

/** Временно вместо экранов 7–9 (T-306, T-505): водитель есть, место занято. */
export function Booked({ request, banner, onBack }: StageProps) {
  const { booked: t, tabs } = useMessages();
  const timeText = useTimeText();
  const { trip } = request;
  return (
    <Screen
      header={<Header title={t.title} onBack={onBack} />}
      banner={banner}
      footer={
        <BottomBar>
          <Button label={tabs.trips} onPress={onBack} />
        </BottomBar>
      }
    >
      <Card>
        {trip && <Row label={t.time} value={timeText(tripMinutes(trip))} />}
        <SeatRows request={request} />
        <Txt variant="small" color="muted">
          {t.next}
        </Txt>
      </Card>
      {trip?.driver && (
        <Card>
          <DriverLine driver={trip.driver} />
        </Card>
      )}
      {trip && <MeetingPlace trip={trip} />}
    </Screen>
  );
}
