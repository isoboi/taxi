import { format } from '@taxi/i18n';
import { useApi, useLanguage } from './app-provider';
import { catalogSchema, priceRange, type Route, somoni } from '@taxi/shared';
import { useMessages } from '@taxi/ui';
import { useQuery } from '@tanstack/react-query';

export function useCatalog() {
  const api = useApi();
  return useQuery({
    queryKey: ['catalog'],
    queryFn: () => api.call(catalogSchema, 'GET', '/catalog/routes'),
  });
}

/** Готовые подписи: «Худжанд — Душанбе», «150 или 170 сомони», «26 декабря». */
export function useTexts() {
  const { search, months } = useMessages();
  const { language } = useLanguage();
  return {
    route: ({ from, to }: Pick<Route, 'from' | 'to'>) =>
      format(search.route, { from: from.city[language], to: to.city[language] }),
    price: (seatPrices: number[], count: number) => {
      const { low, high } = priceRange(seatPrices, count);
      return low === high
        ? format(search.price, { sum: somoni(low) })
        : format(search.priceOr, { low: somoni(low), high: somoni(high) });
    },
    date: (date: string) => {
      const [, month = 1, day = 1] = date.split('-').map(Number);
      return format(search.dayMonth, { day, month: months[month - 1] ?? '' });
    },
  };
}
