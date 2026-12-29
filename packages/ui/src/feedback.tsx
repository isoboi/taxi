import { radius, space } from '@taxi/tokens';
import { type ReactNode, useEffect, useState } from 'react';
import { AccessibilityInfo, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from './button';
import { type Tone, toneColors } from './card';
import { IconButton } from './icon-button';
import { Txt } from './text';
import { useColors, useMessages } from './theme';

interface BannerProps {
  text: string;
  tone?: Tone;
  action?: { label: string; onPress: () => void | Promise<void> };
}

/** Появилась: диктор читает её сразу. */
export function Banner({ text, tone = 'error', action }: BannerProps) {
  const colors = useColors();
  const { background, text: color } = toneColors(tone);
  return (
    <View
      style={[styles.banner, { backgroundColor: colors[background] }]}
      accessibilityLiveRegion="polite"
    >
      <Txt variant="strong" color={color} accessibilityRole="alert">
        {text}
      </Txt>
      {action && <Button variant="secondary" {...action} />}
    </View>
  );
}

interface BottomBarProps {
  caption?: string;
  value?: string;
  /** Ниже панель разделов: место под жестами телефона занимает она. */
  aboveTabs?: boolean;
  children: ReactNode;
}

export function BottomBar({ caption, value, aboveTabs, children }: BottomBarProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: colors.card,
          borderColor: colors.line,
          paddingBottom: (aboveTabs ? 0 : insets.bottom) + space.md,
        },
      ]}
    >
      {value && (
        <View style={styles.sum} accessible accessibilityLabel={`${caption ?? ''} ${value}`.trim()}>
          <Txt variant="small" color="muted" style={styles.caption}>
            {caption}
          </Txt>
          <Txt variant="title">{value}</Txt>
        </View>
      )}
      {children}
    </View>
  );
}

/** В телефоне попросили меньше движения: окно появляется без выезда. */
function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => active && setReduce(value));
    const listener = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => {
      active = false;
      listener.remove();
    };
  }, []);
  return reduce;
}

interface SheetProps {
  visible: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

export function Sheet({ visible, title, onClose, children }: SheetProps) {
  const colors = useColors();
  const { ui } = useMessages();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      animationType={reduceMotion ? 'none' : 'slide'}
      onRequestClose={onClose}
    >
      <View style={[styles.sheetArea, { paddingTop: insets.top + space.xl }]}>
        {/* диктору хватает кнопки «Закрыть» */}
        <Pressable
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.backdrop }]}
          onPress={onClose}
          accessible={false}
          importantForAccessibility="no"
        />
        <View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            { backgroundColor: colors.card, paddingBottom: insets.bottom + space.lg },
          ]}
        >
          <View style={styles.sheetHead}>
            <Txt variant="title" accessibilityRole="header" style={styles.sheetTitle}>
              {title}
            </Txt>
            <IconButton icon="close" label={ui.close} onPress={onClose} />
          </View>
          <ScrollView style={styles.sheetScroll} contentContainerStyle={styles.sheetContent}>
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/** Без мигания: анимация у нас только в ответ на действие. */
export function Skeleton({ height }: { height: number }) {
  const colors = useColors();
  const { ui } = useMessages();
  return (
    <View
      accessible
      accessibilityLabel={ui.loading}
      style={{ height, borderRadius: radius.card, backgroundColor: colors.line }}
    />
  );
}

interface EmptyStateProps {
  title: string;
  text?: string;
  action?: { label: string; onPress: () => void | Promise<void> };
}

export function EmptyState({ title, text, action }: EmptyStateProps) {
  return (
    <View style={styles.empty}>
      <Txt variant="heading" center>
        {title}
      </Txt>
      {text && (
        <Txt color="muted" center>
          {text}
        </Txt>
      )}
      {action && <Button variant="secondary" {...action} />}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { borderRadius: radius.button, padding: space.md, gap: space.sm },
  bar: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    gap: space.md,
    borderTopWidth: 1,
    borderTopLeftRadius: radius.bar,
    borderTopRightRadius: radius.bar,
  },
  // крупный шрифт на узком экране: сумма уходит на новую строку, а не сжимает подпись
  sum: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: space.md,
  },
  caption: { flexShrink: 1 },
  sheetArea: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    flexShrink: 1,
    padding: space.lg,
    gap: space.md,
    borderTopLeftRadius: radius.bar,
    borderTopRightRadius: radius.bar,
  },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  sheetTitle: { flex: 1 },
  sheetScroll: { flexGrow: 0 },
  sheetContent: { gap: space.md },
  empty: { alignItems: 'center', gap: space.sm, padding: space.xl },
});
