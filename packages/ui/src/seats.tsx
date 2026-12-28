import { format } from '@taxi/i18n';
import { type ColorName, radius, space } from '@taxi/tokens';
import { Pressable, StyleSheet, View } from 'react-native';
import { MAX_FONT_SCALE, Txt } from './text';
import { useColors, useMessages } from './theme';

/** SEAT-1: 1 спереди, 2 сзади слева, 3 в центре, 4 справа. Тот же номер, что seatNo на сервере. */
export type SeatNo = 1 | 2 | 3 | 4;
const FRONT: SeatNo = 1;
const BACK: SeatNo[] = [2, 3, 4];

export type SeatStatus = 'free' | 'own' | 'held' | 'taken';
export interface Seat {
  seatNo: SeatNo;
  status: SeatStatus;
  /** Готовый текст: «150 сомони». */
  price?: string;
  /** Для водителя: имя пассажира. Пассажиру имён попутчиков не показываем (SEAT-12). */
  caption?: string;
}

const looks: Record<SeatStatus, { bg: ColorName; line: ColorName; text: ColorName }> = {
  free: { bg: 'seat', line: 'seatLine', text: 'text' },
  own: { bg: 'accent', line: 'accent', text: 'onAccent' },
  held: { bg: 'holdBg', line: 'holdLine', text: 'holdText' },
  taken: { bg: 'seatTaken', line: 'seatTaken', text: 'text' },
};

function useSeatText() {
  const { ui } = useMessages();
  const names = { 1: ui.seat1, 2: ui.seat2, 3: ui.seat3, 4: ui.seat4 };
  const statuses = { free: ui.seatFree, own: ui.seatOwn, held: ui.seatHeld, taken: ui.seatTaken };
  return { names, statuses };
}

interface SeatMapProps {
  seats: Seat[];
  /** Имя водителя. Нет: «ищем». */
  driver?: string;
  /** Нет: схема только для просмотра. */
  onPress?: (seatNo: SeatNo) => void;
  /** Что можно нажать. Пассажир выбирает свободные, водитель в «Своих пассажирах» занятые. */
  canPress?: (seat: Seat) => boolean;
}

const isSelectable = ({ status }: Seat) => status === 'free' || status === 'own';

export function SeatMap({ seats, driver, onPress, canPress = isSelectable }: SeatMapProps) {
  const colors = useColors();
  const { ui } = useMessages();
  const { names, statuses } = useSeatText();

  const cell = (seatNo: SeatNo) => {
    // места нет в ответе: занятым его назвать нельзя, а нажать не на что
    const seat = seats.find((item) => item.seatNo === seatNo) ?? { seatNo, status: 'taken' };
    const look = looks[seat.status];
    const status = seat.caption ?? statuses[seat.status];
    const main = seat.status === 'free' ? (seat.price ?? status) : status;
    const spoken = [names[seatNo], status, seat.status === 'taken' ? undefined : seat.price];
    const enabled = onPress !== undefined && canPress(seat);
    return (
      <Pressable
        key={seatNo}
        accessible
        accessibilityRole={onPress ? 'button' : 'text'}
        accessibilityLabel={spoken.filter(Boolean).join(', ')}
        accessibilityState={onPress && { disabled: !enabled, selected: seat.status === 'own' }}
        disabled={!enabled}
        onPress={() => onPress?.(seatNo)}
        style={({ pressed }) => [
          styles.seat,
          {
            backgroundColor: colors[look.bg],
            borderColor: colors[look.line],
            borderStyle: seat.status === 'held' ? 'dashed' : 'solid',
          },
          pressed && styles.pressed,
        ]}
      >
        <Txt variant="label" color={look.text} center maxFontSizeMultiplier={MAX_FONT_SCALE}>
          {main}
        </Txt>
      </Pressable>
    );
  };

  return (
    <View style={[styles.cabin, { backgroundColor: colors.well, borderColor: colors.line }]}>
      <View style={styles.line}>
        <View
          accessible
          accessibilityLabel={`${ui.driver}: ${driver ?? ui.driverSearch}`}
          style={[
            styles.seat,
            {
              borderColor: colors.seatLine,
              borderStyle: driver ? 'solid' : 'dashed',
              backgroundColor: driver ? colors.soft : 'transparent',
            },
          ]}
        >
          <Txt variant="label" color="muted" center maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {ui.driver}
          </Txt>
          <Txt variant="label" center numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {driver ?? ui.driverSearch}
          </Txt>
        </View>
        <View style={styles.gap} />
        {cell(FRONT)}
      </View>
      <View style={styles.line}>{BACK.map(cell)}</View>
    </View>
  );
}

/** Маленькая схема в карточке. Нажимается вся карточка, а не места. */
export function SeatMini({ seats }: { seats: Seat[] }) {
  const colors = useColors();
  const { ui } = useMessages();
  const free = seats.filter(({ status }) => status === 'free').length;
  const dot = (seatNo: SeatNo) => {
    const look = looks[seats.find((seat) => seat.seatNo === seatNo)?.status ?? 'taken'];
    return (
      <View
        key={seatNo}
        style={[styles.dot, { backgroundColor: colors[look.bg], borderColor: colors[look.line] }]}
      />
    );
  };
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={format(ui.seatMini, { free, total: BACK.length + 1 })}
      style={[styles.mini, { backgroundColor: colors.well }]}
    >
      <View style={styles.miniLine}>
        <View style={[styles.dot, { backgroundColor: colors.muted, borderColor: colors.muted }]} />
        <View style={styles.dotGap} />
        {dot(FRONT)}
      </View>
      <View style={styles.miniLine}>{BACK.map(dot)}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  cabin: { borderRadius: 32, borderWidth: 1, padding: space.lg, gap: space.lg },
  line: { flexDirection: 'row', gap: space.sm },
  gap: { flex: 1 },
  seat: {
    flex: 1,
    minHeight: 76,
    borderWidth: 2,
    borderRadius: radius.button,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xs,
  },
  pressed: { opacity: 0.7 },
  mini: { alignSelf: 'flex-start', borderRadius: 12, padding: 6, gap: 4 },
  miniLine: { flexDirection: 'row', gap: 3 },
  dot: { width: 12, height: 12, borderRadius: 4, borderWidth: 1.5 },
  dotGap: { width: 12 },
});
