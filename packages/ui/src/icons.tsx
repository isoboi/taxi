import type { ColorName } from '@taxi/tokens';
import Svg, { Path } from 'react-native-svg';
import { useColors } from './theme';

const paths = {
  back: 'M15 5l-7 7 7 7',
  minus: 'M6 12h12',
  plus: 'M6 12h12M12 6v12',
  close: 'M6 6l12 12M18 6L6 18',
  pin: 'M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z',
} as const;

interface IconProps {
  name: keyof typeof paths;
  color?: ColorName;
  size?: number;
  filled?: boolean;
}

/** Диктор иконку не читает: название даёт кнопка или текст рядом. */
export function Icon({ name, color = 'text', size = 24, filled = false }: IconProps) {
  const colors = useColors();
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      <Path
        d={paths[name]}
        stroke={colors[color]}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill={filled ? colors[color] : 'none'}
      />
    </Svg>
  );
}
