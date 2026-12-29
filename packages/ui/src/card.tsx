import { type ColorName, radius, space } from '@taxi/tokens';
import type { ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Txt } from './text';
import { useColors } from './theme';

export function Card({ children }: { children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.cardLine }]}>
      {children}
    </View>
  );
}

const tones = {
  ok: ['okBg', 'okText'],
  wait: ['waitBg', 'waitText'],
  error: ['errorBg', 'errorText'],
  neutral: ['soft', 'text'],
} as const satisfies Record<string, readonly [ColorName, ColorName]>;
export type Tone = keyof typeof tones;

export function toneColors(tone: Tone) {
  const [background, text] = tones[tone];
  return { background, text };
}

export function Tag({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  const colors = useColors();
  const { background, text } = toneColors(tone);
  return (
    <View style={[styles.tag, { backgroundColor: colors[background] }]}>
      <Txt variant="label" color={text}>
        {label}
      </Txt>
    </View>
  );
}

export function Divider() {
  const colors = useColors();
  return <View style={{ height: 1, backgroundColor: colors.line }} />;
}

/** Подпись слева, значение справа. Диктор читает их вместе. */
export function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={`${label}: ${value}`}>
      <Txt color="muted" style={styles.label}>
        {label}
      </Txt>
      <Txt variant="strong" style={styles.value}>
        {value}
      </Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: space.lg,
    gap: space.md,
    borderRadius: radius.card,
    borderWidth: 1,
    // на Android boxShadow давал помехи на экране, поэтому там системная тень
    ...Platform.select({
      android: { elevation: 2 },
      default: { boxShadow: '0 1px 2px rgba(16,35,58,0.06), 0 8px 22px rgba(16,35,58,0.07)' },
    }),
  },
  tag: {
    alignSelf: 'flex-start',
    borderRadius: radius.tag,
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  // подпись короткая: сначала переносится значение, иначе слово рвётся посередине
  label: { flexShrink: 0, maxWidth: '50%' },
  value: { flexShrink: 1, textAlign: 'right' },
});
