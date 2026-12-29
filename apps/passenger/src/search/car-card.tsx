import { CAR_SEATS, type DriverCard, type TripCard } from '@taxi/shared';
import { format } from '@taxi/i18n';
import { space } from '@taxi/tokens';
import { Card, Icon, SeatMini, Tag, type Tone, Txt, useMessages } from '@taxi/ui';
import { Pressable, StyleSheet, View } from 'react-native';
import { isTimeOpen, toSeat, tripMinutes, useTimeText } from './trip-time';
import { useTexts } from './use-catalog';

function useDriverText() {
  const { trip: t } = useMessages();
  return ({ rating, model, color }: DriverCard) => ({
    // REV-2
    rating: rating === null ? t.newDriver : rating.toFixed(1).replace('.', ','),
    vehicle: `${model}, ${color}`,
  });
}

export function DriverLine({ driver }: { driver: DriverCard }) {
  const { rating, vehicle } = useDriverText()(driver);
  return (
    <View>
      <View style={styles.driver}>
        <Txt variant="strong" style={styles.shrink}>
          {driver.name}
        </Txt>
        {driver.rating !== null && <Icon name="star" size={16} color="holdLine" filled />}
        <Txt variant="small" color="muted">
          {rating}
        </Txt>
      </View>
      <Txt variant="small" color="muted">
        {vehicle}
      </Txt>
    </View>
  );
}

interface CarCardProps {
  title: string;
  subtitle?: string;
  tags: { label: string; tone: Tone }[];
  driver: DriverCard | null;
  seats: TripCard['seats'];
  /** Сколько мест ищут. */
  count: number;
  onPress: () => void;
}

export function CarCard({ title, subtitle, tags, driver, seats, count, onPress }: CarCardProps) {
  const texts = useTexts();
  const driverText = useDriverText();
  // своё удержанное место для человека тоже свободно
  const free = seats.filter(({ status }) => status === 'free' || status === 'mine');
  const price = texts.price(
    free.map((seat) => seat.price),
    count,
  );
  const about = driver && driverText(driver);
  const spoken = [
    title,
    subtitle,
    ...tags.map(({ label }) => label),
    driver?.name,
    about?.rating,
    about?.vehicle,
    price,
  ];

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken.filter(Boolean).join(', ')}
      onPress={onPress}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <Card>
        <View style={styles.row}>
          <View style={styles.grow}>
            <Txt variant="title">{title}</Txt>
            {subtitle && (
              <Txt variant="small" color="muted">
                {subtitle}
              </Txt>
            )}
          </View>
          <SeatMini seats={seats.map(toSeat)} />
        </View>
        {driver && <DriverLine driver={driver} />}
        <View style={styles.bottom}>
          {tags.map(({ label, tone }) => (
            <Tag key={label} label={label} tone={tone} />
          ))}
          <Txt variant="heading" style={styles.price}>
            {price}
          </Txt>
        </View>
      </Card>
    </Pressable>
  );
}

interface TripCardViewProps {
  trip: TripCard;
  count: number;
  onPress: () => void;
}

/** Карточка экрана 3: машина с водителем или группа, которой водителя ещё ищем. */
export function TripCardView({ trip, count, onPress }: TripCardViewProps) {
  const { trip: t } = useMessages();
  const timeText = useTimeText();
  const { driver, seats, people } = trip;
  const minutes = tripMinutes(trip);
  const need = CAR_SEATS - people;
  const tags: CarCardProps['tags'] = driver
    ? [
        { label: t.hasDriver, tone: 'ok' },
        { label: t.yourSeat, tone: 'neutral' },
      ]
    : [
        { label: t.noDriver, tone: 'wait' },
        { label: need === 1 ? t.needOne : format(t.needFew, { count: need }), tone: 'neutral' },
      ];
  return (
    <CarCard
      title={timeText(minutes)}
      subtitle={isTimeOpen(minutes) ? t.exactLater : undefined}
      tags={tags}
      driver={driver}
      seats={seats}
      count={count}
      onPress={onPress}
    />
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  grow: { flex: 1 },
  bottom: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  driver: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  shrink: { flexShrink: 1 },
  price: { flexGrow: 1, textAlign: 'right' },
  pressed: { opacity: 0.8 },
});
