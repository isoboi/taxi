import { z } from 'zod';

/** На двух языках сразу: язык в приложении меняют и без сети. */
const localizedSchema = z.object({ ru: z.string(), tg: z.string() });

export const routeEndSchema = z.object({
  cityId: z.uuid(),
  city: localizedSchema,
  /** MEET-1: одно место встречи на город. */
  place: z.object({
    id: z.uuid(),
    name: localizedSchema,
    lat: z.number(),
    lng: z.number(),
    arriveBeforeMin: z.int(),
  }),
});
export type RouteEnd = z.infer<typeof routeEndSchema>;

export const routeSchema = z.object({
  id: z.uuid(),
  from: routeEndSchema,
  to: routeEndSchema,
  /** Цены за место в дирамах. */
  priceBack: z.int(),
  priceFront: z.int(),
});
export type Route = z.infer<typeof routeSchema>;

/** GET /catalog/routes */
export const catalogSchema = z.object({ routes: z.array(routeSchema) });
export type Catalog = z.infer<typeof catalogSchema>;
