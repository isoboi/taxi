import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { type AdminRoute, routeSeatPrices } from '@taxi/shared';

export const routeText = ({ from, to }: AdminRoute): string => `${from.city.ru} → ${to.city.ru}`;

/** «5 ч 10 мин», «2 ч», «30 мин». */
export function durationText(total: number): string {
  const { hours, minutes } = adminTexts.catalog;
  const parts = [
    { text: hours, count: Math.floor(total / 60) },
    { text: minutes, count: total % 60 },
  ];
  return parts
    .filter(({ count }) => count > 0)
    .map(({ text, count }) => format(text, { count }))
    .join(' ');
}

/** «Вся машина»: все места по своей цене. */
export const wholeCar = (route: { priceBack: number; priceFront: number }): number =>
  routeSeatPrices(route).reduce((sum, price) => sum + price, 0);
