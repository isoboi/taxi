import type { ColorName } from '@taxi/tokens';
import Svg, { Path } from 'react-native-svg';
import { useColors } from './theme';

const paths = {
  back: 'M15 5l-7 7 7 7',
  minus: 'M6 12h12',
  plus: 'M6 12h12M12 6v12',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  close: 'M6 6l12 12M18 6L6 18',
  pin: 'M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  swap: 'M8 4v15M4.5 15.5L8 19l3.5-3.5M16 20V5M12.5 8.5L16 5l3.5 3.5',
  car: 'M5 11l1.6-4.5A2 2 0 0 1 8.5 5h7a2 2 0 0 1 1.9 1.5L19 11M4 17v-4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4zM6 17v2M18 17v2M7.5 14h.01M16.5 14h.01',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c0-3.3 3.6-5.5 8-5.5s8 2.2 8 5.5',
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
