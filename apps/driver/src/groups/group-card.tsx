import { format } from '@taxi/i18n';
import { clock } from '@taxi/mobile';
import { CAR_SEATS, type GroupCard } from '@taxi/shared';
import { space } from '@taxi/tokens';
import { Button, Card, Tag, Txt, useMessages } from '@taxi/ui';
import { StyleSheet, View } from 'react-native';
import { useSum, useTimeOn } from './parts';

interface GroupCardViewProps {
  group: GroupCard;
  /** День списка: время в этот день пишем без даты. */
  date: string;
  /** Только что пропала из списка. */
  isGone: boolean;
  onPress: () => void;
}

export function GroupCardView({ group, date, isGone, onPress }: GroupCardViewProps) {
  const { groups: t, trip } = useMessages();
  const sum = useSum();
  const timeOn = useTimeOn(date);
  const { departsAt, people, isFull, isUrgent, freeFrom } = group;
  const time = format(trip.departAt, { time: clock(departsAt) });
  const count = format(isFull ? t.ready : t.gathering, { count: people, total: CAR_SEATS });
  // DRV-9: взять нельзя, но посмотреть можно
  const action = freeFrom ? t.composition : isFull ? t.look : t.early;
  return (
    <View style={isGone && styles.gone}>
      <Card>
        <View style={styles.row}>
          <Txt variant="title" style={styles.time}>
            {time}
          </Txt>
          <Txt variant="title">{sum(group.money.driver)}</Txt>
        </View>
        {!isFull && !isGone && (
          <Txt variant="small" color="muted">
            {t.mayChange}
          </Txt>
        )}
        <View style={styles.row}>
          {isGone ? (
            <Tag label={t.gone} />
          ) : (
            <>
              {isUrgent && <Tag label={t.urgent} tone="error" />}
              <Tag label={count} tone={isFull ? 'ok' : 'wait'} />
              {/* DRV-9: видно, но взять нельзя */}
              {freeFrom && <Tag label={format(t.freeFrom, { time: timeOn(freeFrom) })} />}
            </>
          )}
        </View>
        {!isGone && (
          <Button
            variant={freeFrom ? 'secondary' : 'primary'}
            label={action}
            accessibilityLabel={`${action}: ${time}, ${sum(group.money.driver)}`}
            onPress={onPress}
          />
        )}
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  gone: { opacity: 0.5 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  time: { flexGrow: 1 },
});
