import { format } from '@taxi/i18n';
import { radius, space } from '@taxi/tokens';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button } from './button';
import { Card } from './card';
import { Icon } from './icons';
import { MAX_FONT_SCALE, Txt, type TxtProps } from './text';
import { useColors, useMessages } from './theme';

function minutes(time: string): number {
  const [hours = 0, rest = 0] = time.split(':').map(Number);
  return hours * 60 + rest;
}

const clock = (value: number) =>
  `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;

const LABELS = 5;

interface TimeScaleProps {
  /** Границы дня: day_start и day_end из GET /config. */
  start: string;
  end: string;
  from: string;
  to: string;
  wish?: string;
}

export function TimeScale({ start, end, from, to, wish }: TimeScaleProps) {
  const colors = useColors();
  const { ui } = useMessages();
  const [first, last] = [minutes(start), minutes(end)];
  const percent = (time: string) =>
    Math.min(100, Math.max(0, ((minutes(time) - first) / (last - first)) * 100));
  const left = percent(from);
  const labels = Array.from({ length: LABELS }, (_, index) =>
    clock(Math.round(first + ((last - first) * index) / (LABELS - 1))),
  );
  return (
    <View
      accessible
      accessibilityLabel={format(wish ? ui.timeRangeWish : ui.timeRange, {
        from,
        to,
        ...(wish && { wish }),
      })}
      style={styles.scale}
    >
      <View style={[styles.track, { backgroundColor: colors.line }]}>
        <View
          style={[
            styles.range,
            { backgroundColor: colors.accent, left: `${left}%`, width: `${percent(to) - left}%` },
          ]}
        />
        {wish && (
          <View
            style={[
              styles.wish,
              { left: `${percent(wish)}%`, backgroundColor: colors.text, borderColor: colors.card },
            ]}
          />
        )}
      </View>
      <View style={styles.labels}>
        {labels.map((label) => (
          <Txt key={label} variant="scale" color="muted" maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {label}
          </Txt>
        ))}
      </View>
    </View>
  );
}

export function formatLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const two = (value: number) => String(value).padStart(2, '0');
  const [hours, mins, secs] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  return hours > 0 ? `${hours}:${two(mins)}:${two(secs)}` : `${mins}:${two(secs)}`;
}

interface CountdownProps extends Omit<TxtProps, 'children'> {
  /** Когда закончится, по времени сервера. */
  until: Date;
  /** На сколько часы сервера впереди часов телефона, мс. */
  serverOffset: number;
  onEnd?: () => void;
}

export function Countdown({ until, serverOffset, onEnd, ...text }: CountdownProps) {
  const { ui } = useMessages();
  const end = until.getTime();
  const [left, setLeft] = useState(() => end - Date.now() - serverOffset);
  const onEndRef = useRef(onEnd);
  useEffect(() => {
    onEndRef.current = onEnd;
  });

  useEffect(() => {
    // считаем от часов, а не вычитаем по секунде: в фоне таймер стоит
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const now = end - Date.now() - serverOffset;
      setLeft(now);
      if (now <= 0) onEndRef.current?.();
      else timer = setTimeout(tick, now % 1000 || 1000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [end, serverOffset]);

  const time = formatLeft(left);
  return (
    <Txt variant="number" {...text} accessibilityLabel={format(ui.timeLeft, { time })}>
      {time}
    </Txt>
  );
}

export function PlateNumber({ value }: { value: string }) {
  const { ui } = useMessages();
  return (
    <View accessible accessibilityLabel={format(ui.plate, { plate: value })} style={styles.plate}>
      <Txt variant="heading" style={styles.plateText}>
        {value}
      </Txt>
    </View>
  );
}

interface PlaceCardProps {
  title: string;
  hint?: string;
  onMap: () => void;
}

export function PlaceCard({ title, hint, onMap }: PlaceCardProps) {
  const { ui } = useMessages();
  return (
    <Card>
      <View style={styles.place}>
        <Icon name="pin" />
        <View style={styles.placeText}>
          <Txt variant="heading">{title}</Txt>
          {hint && (
            <Txt variant="small" color="muted">
              {hint}
            </Txt>
          )}
        </View>
      </View>
      <Button variant="secondary" label={ui.onMap} onPress={onMap} />
    </Card>
  );
}

const KNOB = 18;

const styles = StyleSheet.create({
  scale: { gap: space.sm, paddingTop: space.xs },
  track: { height: 10, borderRadius: 5, marginHorizontal: KNOB / 2 },
  range: { position: 'absolute', top: 0, bottom: 0, borderRadius: 5, minWidth: 10 },
  wish: {
    position: 'absolute',
    top: (10 - KNOB) / 2,
    width: KNOB,
    height: KNOB,
    marginLeft: -KNOB / 2,
    borderRadius: KNOB / 2,
    borderWidth: 3,
  },
  labels: { flexDirection: 'row', justifyContent: 'space-between' },
  // настоящий номер белый с чёрным в любой теме, иначе его труднее узнать на машине
  plate: {
    alignSelf: 'flex-start',
    backgroundColor: '#FFFFFF',
    borderColor: '#10233A',
    borderWidth: 2,
    borderRadius: radius.tag,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
  },
  plateText: { color: '#10233A', letterSpacing: 1 },
  place: { flexDirection: 'row', gap: space.md },
  placeText: { flex: 1 },
});
