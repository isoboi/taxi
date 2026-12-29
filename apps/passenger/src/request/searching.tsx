import { format } from '@taxi/i18n';
import { useConfig } from '@taxi/mobile';
import { space } from '@taxi/tokens';
import { BottomBar, Card, Header, Icon, Screen, Txt, useMessages } from '@taxi/ui';
import { StyleSheet, View } from 'react-native';
import { tripMinutes, useTimeText } from '../search/trip-time';
import { CancelButton, MeetingPlace, SeatRows, type StageProps } from './parts';
import { clock } from './use-refusal';

/** Экран 6. */
export function Searching({ request, actions, isOffline, banner, onBack }: StageProps) {
  const { request: t } = useMessages();
  const timeText = useTimeText();
  const before = useConfig().data?.confirmBeforeMin;
  const { trip, window } = request;
  const [from, to] = [clock(window.start), clock(window.end)];
  const duration = (minutes: number) =>
    minutes % 60 === 0
      ? format(t.hours, { count: minutes / 60 })
      : format(t.minutes, { count: minutes });

  const steps = [
    { label: t.stepGroup, state: t.stepDone, icon: 'check' },
    { label: t.stepSearch, state: t.stepNow, icon: 'person' },
    { label: t.stepDriver, state: t.stepNext, icon: 'car' },
  ] as const;

  return (
    <Screen
      header={<Header title={t.searching} onBack={onBack} />}
      banner={banner}
      footer={
        <BottomBar>
          <CancelButton label={t.cannotGo} actions={actions} disabled={isOffline} />
        </BottomBar>
      }
    >
      <Card>
        {trip && <Txt variant="title">{timeText(tripMinutes(trip))}</Txt>}
        <Txt variant="small" color="muted">
          {from === to ? format(t.youAskedExact, { time: from }) : format(t.youAsked, { from, to })}
        </Txt>
      </Card>
      <Card>
        {steps.map(({ label, state, icon }, index) => (
          <View
            key={label}
            accessible
            accessibilityLabel={`${label}: ${state}`}
            style={styles.step}
          >
            <Icon name={icon} color={index === 2 ? 'muted' : 'text'} />
            <Txt
              variant={index === 1 ? 'strong' : 'body'}
              color={index === 2 ? 'muted' : 'text'}
              style={styles.text}
            >
              {label}
            </Txt>
            <Txt variant="small" color="muted">
              {state}
            </Txt>
          </View>
        ))}
        {/* NODRV-1, NODRV-3 */}
        {request.isUrgent ? (
          <Txt variant="small" color="muted">
            {t.dispatcherUrgent}
          </Txt>
        ) : (
          before !== undefined && (
            <Txt variant="small" color="muted">
              {format(t.dispatcher, { time: duration(before) })}
            </Txt>
          )
        )}
      </Card>
      <Card>
        <SeatRows request={request} />
      </Card>
      {trip && <MeetingPlace trip={trip} />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  step: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  text: { flex: 1 },
});
