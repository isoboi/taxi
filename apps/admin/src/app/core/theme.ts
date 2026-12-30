import { themes } from '@taxi/tokens';

/** Цвета живут в packages/tokens. Здесь они становятся переменными для стилей: --bg, --text… */
export function applyTheme(root: HTMLElement): void {
  for (const [name, value] of Object.entries(themes.passenger))
    root.style.setProperty(`--${name}`, value);
}
