import { format } from '@taxi/i18n';
import { type DriverCar, serviceMinutes, toTime } from '@taxi/shared';
import { space } from '@taxi/tokens';
import { Card, Icon, SeatMini, Tag, Txt, useMessages } from '@taxi/ui';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTexts } from './use-catalog';

interface CarCardProps {
  car: DriverCar;
  /** Сколько мест ищут. */
  seats: number;
  minutesLeft: number;
  onPress: () => void;
}

export function CarCard({ car, seats, minutesLeft, onPress }: CarCardProps) {
  const { now: t } = useMessages();
  const texts = useTexts();
  const { driver, departsAt } = car;
  const free = car.seats.filter(({ status }) => status === 'free').map(({ price }) => price);

  const left =
    minutesLeft < 60
      ? format(t.inMinutes, { minutes: minutesLeft })
      : format(t.inHours, { hours: Math.floor(minutesLeft / 60), minutes: minutesLeft % 60 });
  const departs = format(t.departAt, { time: toTime(serviceMinutes(new Date(departsAt))) });
  const rating = driver.rating === null ? t.newDriver : driver.rating.toFixed(1).replace('.', ',');
  const vehicle = `${driver.model}, ${driver.color}`;
  const freeText = format(t.free, { count: free.length });
  const price = texts.price(free, seats);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[left, departs, driver.name, rating, vehicle, freeText, price].join(', ')}
      onPress={onPress}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <Card>
        <View style={styles.row}>
          <View style={styles.grow}>
            <Txt variant="title">{left}</Txt>
            <Txt variant="small" color="muted">
              {departs}
            </Txt>
          </View>
          <SeatMini
            seats={car.seats.map(({ seatNo, status }) => ({
              seatNo,
              status: status === 'mine' ? 'own' : status,
            }))}
          />
        </View>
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
        <View style={styles.row}>
          <Tag label={freeText} tone="ok" />
          <Txt variant="heading" style={styles.price}>
            {price}
          </Txt>
        </View>
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  grow: { flex: 1 },
  driver: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  shrink: { flexShrink: 1 },
  price: { flex: 1, textAlign: 'right' },
  pressed: { opacity: 0.8 },
});
