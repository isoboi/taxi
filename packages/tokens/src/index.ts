// Цвета и размеры из docs/11-design-system.md. Меняешь здесь: поменяй и там.

const light = {
  bg: '#EEF2F6',
  header: '#10233A',
  hill: '#1B3450',
  onHeader: '#FFFFFF',
  onHeaderMuted: '#A9B9CB',
  card: '#FFFFFF',
  cardLine: '#FFFFFF',
  soft: '#EDF1F5',
  well: '#EDF1F5',
  line: '#DFE6ED',
  text: '#10233A',
  muted: '#51637A',
  accent: '#FFC629',
  onAccent: '#10233A',
  selected: '#10233A',
  onSelected: '#FFFFFF',
  seat: '#FFFFFF',
  seatLine: '#6D839B',
  seatTaken: '#D9E1E9',
  holdBg: '#FFF8E1',
  holdLine: '#B98A00',
  holdText: '#6B4E00',
  okBg: '#DFF2E7',
  okText: '#1C6B45',
  waitBg: '#FFF0C2',
  waitText: '#6B4E00',
  errorBg: '#FBE3E1',
  errorText: '#7A1A14',
  danger: '#B3261E',
  onDanger: '#FFFFFF',
  dangerText: '#B3261E',
  focus: '#1B5FC2',
  backdrop: 'rgba(16,35,58,0.5)',
};

export type Colors = typeof light;
export type ColorName = keyof Colors;

const dark: Colors = {
  bg: '#0F1A28',
  header: '#182A3F',
  hill: '#223A54',
  onHeader: '#F4F7FA',
  onHeaderMuted: '#A9B9CB',
  card: '#1B2B3E',
  cardLine: '#28405A',
  soft: '#2B4058',
  well: '#14212F',
  line: '#33485F',
  text: '#F4F7FA',
  muted: '#A9B9CB',
  accent: '#FFC629',
  onAccent: '#10233A',
  selected: '#FFC629',
  onSelected: '#10233A',
  seat: '#1B2B3E',
  seatLine: '#7F95AD',
  seatTaken: '#33485F',
  holdBg: '#46391A',
  holdLine: '#FFD978',
  holdText: '#FFD978',
  okBg: '#1C4435',
  okText: '#7FE0AE',
  waitBg: '#46391A',
  waitText: '#FFD978',
  errorBg: '#4A2226',
  errorText: '#FFC9C3',
  danger: '#B3261E',
  onDanger: '#FFFFFF',
  dangerText: '#FFA79E',
  focus: '#8FC0FF',
  backdrop: 'rgba(0,0,0,0.6)',
};

/** Пассажир в светлой теме, водитель в тёмной. Имена цветов общие. */
export const themes = { passenger: light, driver: dark };
export type ThemeName = keyof typeof themes;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;

export const radius = {
  tag: 9,
  segment: 12,
  small: 14,
  segmented: 15,
  button: 18,
  card: 22,
  bar: 24,
  header: 28,
} as const;

export const size = { touch: 48, secondary: 54, primary: 60 } as const;

export const LINE_HEIGHT = 1.35;

export const typography = {
  display: { size: 32, weight: 800 },
  number: { size: 28, weight: 800 },
  title: { size: 24, weight: 700 },
  heading: { size: 19, weight: 700 },
  button: { size: 18, weight: 700 },
  strong: { size: 16, weight: 600 },
  body: { size: 16, weight: 400 },
  small: { size: 14, weight: 400 },
  label: { size: 13, weight: 500 },
  /** Только цифры на шкале времени. */
  scale: { size: 12, weight: 500 },
} as const;
export type TypographyName = keyof typeof typography;
