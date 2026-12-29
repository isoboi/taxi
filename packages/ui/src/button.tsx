import { type ColorName, radius, size, space } from '@taxi/tokens';
import { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet } from 'react-native';
import { Txt } from './text';
import { useColors, useMessages } from './theme';

const variants = {
  primary: { bg: 'accent', text: 'onAccent', minHeight: size.primary, radius: radius.button },
  secondary: { bg: 'soft', text: 'text', minHeight: size.secondary, radius: radius.small },
  danger: { bg: 'danger', text: 'onDanger', minHeight: size.secondary, radius: radius.small },
  text: { bg: undefined, text: 'focus', minHeight: size.touch, radius: radius.small },
} as const satisfies Record<
  string,
  { bg: ColorName | undefined; text: ColorName; minHeight: number; radius: number }
>;

export interface ButtonProps {
  label: string;
  /** Вернула Promise: до ответа кнопка в состоянии «отправляем» и второй раз не нажимается. */
  onPress: () => void | Promise<void>;
  variant?: keyof typeof variants;
  disabled?: boolean;
  busy?: boolean;
  /** Для диктора, если на экране несколько одинаковых кнопок. */
  accessibilityLabel?: string;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled,
  busy,
  accessibilityLabel = label,
}: ButtonProps) {
  const colors = useColors();
  const { ui } = useMessages();
  const [pending, setPending] = useState(false);
  // состояние обновится только при перерисовке, а второе нажатие бывает раньше
  const locked = useRef(false);
  const { bg, text, minHeight, radius: borderRadius } = variants[variant];
  const isBusy = pending || busy === true;

  const press = async () => {
    if (locked.current) return;
    const result = onPress();
    if (!result) return;
    locked.current = true;
    setPending(true);
    try {
      await result;
    } finally {
      locked.current = false;
      setPending(false);
    }
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={isBusy ? `${accessibilityLabel}. ${ui.sending}` : accessibilityLabel}
      accessibilityState={{ disabled: disabled === true || isBusy, busy: isBusy }}
      disabled={disabled === true || isBusy}
      onPress={() => void press()}
      style={({ pressed }) => [
        styles.button,
        { minHeight, borderRadius, backgroundColor: bg && colors[bg] },
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      {isBusy && <ActivityIndicator color={colors[text]} />}
      <Txt
        variant={variant === 'primary' ? 'button' : 'strong'}
        color={text}
        center
        style={styles.label}
      >
        {isBusy ? ui.sending : label}
      </Txt>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  label: { flexShrink: 1 },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.8 },
});
