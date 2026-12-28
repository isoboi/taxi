import { type ColorName, LINE_HEIGHT, typography, type TypographyName } from '@taxi/tokens';
import { Text, type TextProps, type TextStyle } from 'react-native';
import { useColors } from './theme';

const families = {
  400: 'Onest_400Regular',
  500: 'Onest_500Medium',
  600: 'Onest_600SemiBold',
  700: 'Onest_700Bold',
  800: 'Onest_800ExtraBold',
};

/** fontWeight не ставим: Android подменил бы файл шрифта поддельным жирным. */
export function fontStyle(name: TypographyName): TextStyle {
  const { size, weight } = typography[name];
  return {
    fontFamily: families[weight],
    fontSize: size,
    lineHeight: Math.round(size * LINE_HEIGHT),
  };
}

/** Для текста в клетках постоянного размера: крупнее он бы не поместился. */
export const MAX_FONT_SCALE = 1.3;

export interface TxtProps extends TextProps {
  variant?: TypographyName;
  color?: ColorName;
  center?: boolean;
}

export function Txt({ variant = 'body', color = 'text', center, style, ...rest }: TxtProps) {
  const colors = useColors();
  return (
    <Text
      {...rest}
      style={[
        fontStyle(variant),
        { color: colors[color] },
        center && { textAlign: 'center' },
        style,
      ]}
    />
  );
}
