import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { type AdminRoute, routeSeatPrices } from '@taxi/shared';

export const routeText = ({ from, to }: AdminRoute): string => `${from.city.ru} → ${to.city.ru}`;

export const durationText = (minutes: number): string =>
  format(adminTexts.catalog.durationValue, {
    hours: Math.floor(minutes / 60),
    minutes: minutes % 60,
  });

/** «Вся машина»: все места по своей цене. */
export const wholeCar = (route: { priceBack: number; priceFront: number }): number =>
  routeSeatPrices(route).reduce((sum, price) => sum + price, 0);
