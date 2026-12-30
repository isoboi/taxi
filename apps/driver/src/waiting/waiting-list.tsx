import { format } from '@taxi/i18n';
import { clock, useErrorText, useSeatNames } from '@taxi/mobile';
import { CAR_SEATS, type RouteEnd, type WaitingRider } from '@taxi/shared';
import { space } from '@taxi/tokens';
import { Banner, Button, Card, Icon, Tag, Txt, useMessages } from '@taxi/ui';
import { type ReactNode, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSum, useTimeOn } from '../groups/parts';
import { useActiveTrips } from '../trips/use-trips';
import { TakeSheet } from './take-sheet';
import { useFits } from './use-fits';

interface WaitingListProps {
  riders: WaitingRider[];
  from: RouteEnd;
  /** День списка: время в этот день пишем без даты. */
  date: string;
  empty: ReactNode;
  onRefresh: () => Promise<unknown>;
  /** Открыть машину, куда он сел. */
  onTaken: (tripId: string) => void;
  /** Есть только в «Нашли ещё». */
  onSkip?: (requestId: string) => Promise<void>;
}

/** Ждущие пассажиры. «Взять» сначала показывает, на что он соглашается. */
export function WaitingList(props: WaitingListProps) {
  const { riders, from, date, empty, onRefresh, onTaken, onSkip } = props;
  const errorText = useErrorText();
  const trips = useActiveTrips().data?.items;
  const [chosen, setChosen] = useState<WaitingRider | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const isMoved = ({ tripId, departsAt }: WaitingRider) => {
    const car = trips?.find(({ id }) => id === tripId);
    return car !== undefined && Date.parse(car.departsAt) !== Date.parse(departsAt);
  };
  return (
    <>
      {problem && <Banner text={problem} />}
      {riders.length === 0 && empty}
      {riders.map((rider) => (
        <WaitingCard
          key={rider.requestId}
          rider={rider}
          date={date}
          isMoved={isMoved(rider)}
          onTake={() => {
            setProblem(null);
            setChosen(rider);
          }}
          onSkip={
            onSkip &&
            (async () => {
              setProblem(null);
              try {
                await onSkip(rider.requestId);
              } catch (error) {
                setProblem(errorText(error));
              }
            })
          }
        />
      ))}
      {chosen && (
        <TakeSheet
          chosen={chosen}
          current={riders.find(({ requestId }) => requestId === chosen.requestId)}
          from={from}
          date={date}
          isMoved={isMoved}
          onRefresh={onRefresh}
          onClose={() => setChosen(null)}
          onTaken={(id) => {
            setChosen(null);
            onTaken(id);
          }}
        />
      )}
    </>
  );
}

interface WaitingCardProps {
  rider: WaitingRider;
  date: string;
  /** DRV-18: ради него выезд машины сдвинется. */
  isMoved: boolean;
  onTake: () => void;
  onSkip?: () => Promise<void>;
}

function WaitingCard({ rider, date, isMoved, onTake, onSkip }: WaitingCardProps) {
  const { waiting: t, groups, search } = useMessages();
  const sum = useSum();
  const fits = useFits();
  const timeOn = useTimeOn(date);
  const seatNames = useSeatNames();
  const { seats, rating, freeFrom, tripId, departsAt, isUrgent, money } = rider;
  const wants = format(t.wants, { time: rider.wantedTime });
  const places = seats.length === CAR_SEATS ? search.wholeCar : seatNames(seats);
  const spoken = `${wants}, ${places}, ${sum(money.driver)}`;
  return (
    <Card>
      <View style={styles.row}>
        <Txt variant="title" style={styles.wants}>
          {wants}
        </Txt>
        <Txt variant="title">{sum(money.driver)}</Txt>
      </View>
      <View>
        <Txt>{fits(rider)}</Txt>
        <View style={styles.row}>
          <Txt>{places},</Txt>
          <View style={styles.rating}>
            {rating !== null && <Icon name="star" size={16} color="accent" filled />}
            <Txt>{rating?.toFixed(1).replace('.', ',') ?? groups.noRating}</Txt>
          </View>
        </View>
      </View>
      {(isUrgent || freeFrom || tripId) && (
        <View style={styles.row}>
          {isUrgent && <Tag label={groups.urgent} tone="error" />}
          {tripId && <Tag label={t.joins} tone="ok" />}
          {isMoved && <Tag label={format(t.moves, { time: clock(departsAt) })} tone="wait" />}
          {/* DRV-9: видно, но взять нельзя */}
          {freeFrom && <Tag label={format(groups.freeFrom, { time: timeOn(freeFrom) })} />}
        </View>
      )}
      <Button
        label={t.take}
        accessibilityLabel={`${t.take}: ${spoken}`}
        disabled={freeFrom !== null}
        onPress={onTake}
      />
      {onSkip && (
        <Button
          variant="text"
          label={t.skip}
          accessibilityLabel={`${t.skip}: ${spoken}`}
          onPress={onSkip}
        />
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  wants: { flexGrow: 1 },
  rating: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
});
