import { format } from '@taxi/i18n';
import { clock, useSeatNames, useTexts } from '@taxi/mobile';
import { CAR_SEATS, type GroupCard, type GroupView, serviceDay, somoni } from '@taxi/shared';
import { space } from '@taxi/tokens';
import { Icon, Row, Txt, useMessages } from '@taxi/ui';
import { StyleSheet, View } from 'react-native';

export function useSum() {
  const { search } = useMessages();
  return (dirams: number) => format(search.price, { sum: somoni(dirams) });
}

/** «23:00», а если это другой день: «05:00, 2 января». */
export function useTimeOn(day: string) {
  const { groups: t } = useMessages();
  const texts = useTexts();
  return (at: string) => {
    const other = serviceDay(new Date(at));
    return other === day
      ? clock(at)
      : format(t.timeDay, { time: clock(at), day: texts.date(other) });
  };
}

/** COM-6: при ставке 0% о комиссии не говорим. */
export function CommissionRows({ money }: { money: GroupCard['money'] }) {
  const { groups: t } = useMessages();
  const sum = useSum();
  if (money.commissionRate === 0) return null;
  const rate = String(money.commissionRate / 100).replace('.', ',');
  return (
    <>
      <Row label={t.passengersPay} value={sum(money.passengers)} />
      <Row label={format(t.commission, { rate })} value={sum(money.commission)} />
    </>
  );
}

type Rider = GroupView['riders'][number];

/** Место, цена, желаемое время и рейтинг. Имя есть только после взятия (DRV-10). */
export function RiderLine({ rider, name }: { rider: Rider; name?: string }) {
  const { groups: t, search } = useMessages();
  const sum = useSum();
  const seatNames = useSeatNames();
  const seats = rider.seats.length === CAR_SEATS ? search.wholeCar : seatNames(rider.seats);
  const wants = format(t.wants, { time: rider.wantedTime });
  const rating = rider.rating?.toFixed(1).replace('.', ',') ?? t.noRating;
  const price = sum(rider.price);
  return (
    <View
      accessible
      accessibilityLabel={[name, seats, price, wants, rating].filter(Boolean).join(', ')}
      style={styles.rider}
    >
      <View style={styles.about}>
        <Txt variant="strong">{name ?? seats}</Txt>
        {name && <Txt>{seats}</Txt>}
        <View style={styles.rating}>
          <Txt variant="small" color="muted">
            {`${wants},`}
          </Txt>
          {rider.rating !== null && <Icon name="star" size={16} color="accent" filled />}
          <Txt variant="small" color="muted">
            {rating}
          </Txt>
        </View>
      </View>
      <Txt variant="strong">{price}</Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  rider: { flexDirection: 'row', gap: space.md, justifyContent: 'space-between' },
  about: { flexShrink: 1 },
  rating: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.xs },
});
