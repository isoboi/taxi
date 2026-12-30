import { clock, useSeatNames } from '@taxi/mobile';
import { format } from '@taxi/i18n';
import { CAR_SEATS, type RequestView, type SeatView } from '@taxi/shared';
import { BottomBar, Button, Card, Header, Icon, Screen, Txt, useMessages } from '@taxi/ui';
import { space } from '@taxi/tokens';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { isTimeOpen, useTimeLeft, useTimeText } from '../search/trip-time';
import { ChangeTimeSheet } from './change-time';
import { CancelButton, SeatRows, type StageProps, TripPlace } from './parts';
import { ShortCard } from './short-card';

/** Занятое место: у него есть желаемое время. Место, которое сейчас выбирают, не считаем. */
const isTaken = (seat: SeatView): seat is SeatView & { wantedTime: string } =>
  seat.wantedTime !== undefined;

/** SEAT-12: о попутчиках только место и время. */
function usePeople({ seats: own, wantedAt, rider, trip }: RequestView): string[] {
  const { request: t } = useMessages();
  const seatNames = useSeatNames();
  // внутри фразы с маленькой буквы
  const names = (seats: RequestView['seats']) => seatNames(seats).toLowerCase();
  const me = { seat: names(own), time: clock(wantedAt) };
  const others = (trip?.seats ?? []).filter((seat) => isTaken(seat) && !own.includes(seat.seatNo));
  return [
    rider ? format(t.yourRider, { ...me, name: rider.name }) : format(t.you, me),
    ...others.map(({ seatNo, status, wantedTime = '' }) =>
      format(status === 'mine' ? t.yourOther : t.other, {
        seat: names([seatNo]),
        time: wantedTime,
      }),
    ),
  ];
}

/** Экран 5. */
export function Gathering({ request, actions, isOffline, banner, onBack }: StageProps) {
  const { request: t, trip: tripTexts } = useMessages();
  const timeText = useTimeText();
  const timeLeft = useTimeLeft();
  const people = usePeople(request);
  const [changing, setChanging] = useState(false);
  const { trip } = request;
  const taken = trip?.seats.filter(isTaken).length ?? 0;

  return (
    <Screen
      header={<Header title={t.gathering} onBack={onBack} />}
      banner={banner}
      footer={
        <BottomBar>
          <Button
            variant="secondary"
            label={t.changeTime}
            disabled={isOffline}
            onPress={() => setChanging(true)}
          />
          <CancelButton label={t.cancel} actions={actions} disabled={isOffline} />
        </BottomBar>
      }
    >
      <Card>
        <Txt variant="display">{format(t.people, { count: taken, total: CAR_SEATS })}</Txt>
        {trip && (
          <View>
            <Txt variant="heading">{timeText(timeLeft(trip))}</Txt>
            {isTimeOpen(timeLeft(trip)) && (
              <Txt variant="small" color="muted">
                {tripTexts.exactLater}
              </Txt>
            )}
          </View>
        )}
      </Card>
      <Card>
        {people.map((text, index) => (
          <View key={index} style={styles.person}>
            <Icon name="person" color={index === 0 ? 'text' : 'muted'} />
            <Txt variant={index === 0 ? 'strong' : 'body'} style={styles.text}>
              {text}
            </Txt>
          </View>
        ))}
      </Card>
      <Card>
        <SeatRows request={request} />
        <Txt variant="small" color="muted">
          {request.isShownToDrivers ? `${t.yours} ${t.shown}` : t.yours}
        </Txt>
      </Card>
      <ShortCard request={request} actions={actions} isOffline={isOffline} />
      {trip && <TripPlace trip={trip} />}
      {changing && (
        <ChangeTimeSheet request={request} actions={actions} onClose={() => setChanging(false)} />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  person: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  text: { flex: 1 },
});
