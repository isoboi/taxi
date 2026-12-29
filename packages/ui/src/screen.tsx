import { radius, space } from '@taxi/tokens';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { IconButton } from './icon-button';
import { Txt } from './text';
import { useColors, useMessages } from './theme';

interface ScreenProps {
  header?: ReactNode;
  /** Полоса под шапкой: «Нет связи». При прокрутке остаётся сверху. */
  banner?: ReactNode;
  /** Не прокручивается: главная кнопка видна всегда, даже на 360 × 640. */
  footer?: ReactNode;
  children: ReactNode;
}

export function Screen({ header, banner, footer, children }: ScreenProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={[styles.screen, { backgroundColor: colors.bg }]}
    >
      {/* под часами телефона, когда шапка уехала */}
      <View style={{ height: insets.top, backgroundColor: header ? colors.header : colors.bg }} />
      {/* шапка уезжает вместе с содержимым: на 360 × 640 с клавиатурой полю иначе нет места */}
      <ScrollView
        style={styles.screen}
        stickyHeaderIndices={[1]}
        contentContainerStyle={{ paddingBottom: footer ? 0 : insets.bottom }}
        keyboardShouldPersistTaps="handled"
      >
        <View>{header}</View>
        <View>{banner && <View style={styles.banner}>{banner}</View>}</View>
        <View style={styles.content}>{children}</View>
      </ScrollView>
      {footer}
    </KeyboardAvoidingView>
  );
}

interface HeaderProps {
  title: string;
  /** Крупный заголовок первого экрана. */
  large?: boolean;
  subtitle?: string;
  onBack?: () => void;
  children?: ReactNode;
}

export function Header({ title, large, subtitle, onBack, children }: HeaderProps) {
  const colors = useColors();
  const { ui } = useMessages();
  return (
    <View style={[styles.header, { backgroundColor: colors.header }]}>
      <View
        style={styles.hills}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Svg width="100%" height="100%" viewBox="0 0 390 80" preserveAspectRatio="none">
          <Path d="M0 80V52L58 22l44 26 62-42 70 50 48-28 56 32 52-24v44z" fill={colors.hill} />
        </Svg>
      </View>
      {onBack && (
        <IconButton
          icon="back"
          label={ui.back}
          onPress={onBack}
          background="hill"
          color="onHeader"
        />
      )}
      <View>
        <Txt variant={large ? 'display' : 'title'} color="onHeader" accessibilityRole="header">
          {title}
        </Txt>
        {subtitle && (
          <Txt variant="small" color="onHeaderMuted">
            {subtitle}
          </Txt>
        )}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  banner: { paddingHorizontal: space.lg, paddingTop: space.md },
  content: { padding: space.lg, gap: space.md },
  header: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.xl,
    gap: space.md,
    borderBottomLeftRadius: radius.header,
    borderBottomRightRadius: radius.header,
    overflow: 'hidden',
  },
  hills: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 80 },
});
