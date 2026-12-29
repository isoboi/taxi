import { type ColorName, radius, size } from '@taxi/tokens';
import { Pressable, StyleSheet } from 'react-native';
import { Icon } from './icons';
import { useColors } from './theme';

interface IconButtonProps {
  icon: 'back' | 'minus' | 'plus' | 'close' | 'swap';
  /** Читает диктор: подписи на экране нет. */
  label: string;
  onPress: () => void;
  disabled?: boolean;
  background?: ColorName;
  color?: ColorName;
}

export function IconButton({
  icon,
  label,
  onPress,
  disabled = false,
  background = 'soft',
  color = 'text',
}: IconButtonProps) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: colors[background] },
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Icon name={icon} color={color} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: size.touch,
    height: size.touch,
    borderRadius: radius.small,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
});
