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

// Админка: /admin/cities, /admin/routes, /admin/meeting-places

const instant = z.iso.datetime({ offset: true });
const title = z.string().trim().min(1).max(100);
const nameSchema = z.object({ ru: title, tg: title });
const reason = z.string().trim().min(1).max(300).optional();
const hasChange = (input: object) =>
  Object.entries(input).some(([key, value]) => key !== 'reason' && value !== undefined);
/** Выключенное пропадает у всех людей сразу, поэтому причина остаётся в журнале. */
const hasReason = (input: { isActive?: boolean | undefined; reason?: string | undefined }) =>
  input.isActive !== false || input.reason !== undefined;

export const adminCitySchema = z.object({
  id: z.uuid(),
  name: localizedSchema,
  isActive: z.boolean(),
});
export type AdminCity = z.infer<typeof adminCitySchema>;
export const adminCitiesSchema = z.array(adminCitySchema);

/** POST /admin/cities */
export const createCitySchema = z.object({ name: nameSchema });
export type CreateCity = z.infer<typeof createCitySchema>;
/** PATCH /admin/cities/{id} */
export const updateCitySchema = z
  .object({ name: nameSchema.optional(), isActive: z.boolean().optional(), reason })
  .refine(hasChange)
  .refine(hasReason, { path: ['reason'] });
export type UpdateCity = z.infer<typeof updateCitySchema>;

const routeFields = {
  /** Деньги в дирамах, за место. Пределы только от опечатки в лишний ноль. */
  priceBack: z.int().min(1).max(1_000_000),
  priceFront: z.int().min(1).max(1_000_000),
  /** SHORT-2. 0: доплату на этом маршруте не просим. */
  surcharge: z.int().min(0).max(1_000_000),
  distanceKm: z.int().min(1).max(2000),
  /** От неё зависит DRV-9. */
  durationMin: z.int().min(1).max(2880),
  /** Линия дороги в формате Encoded Polyline, точность 5 знаков. */
  polyline: z
    .string()
    .regex(/^[?-~]+$/)
    .max(100_000)
    .nullable(),
};

export const adminRouteSchema = z.object({
  id: z.uuid(),
  from: z.object({ cityId: z.uuid(), city: localizedSchema }),
  to: z.object({ cityId: z.uuid(), city: localizedSchema }),
  priceBack: z.int(),
  priceFront: z.int(),
  surcharge: z.int(),
  distanceKm: z.int(),
  durationMin: z.int(),
  polyline: z.string().nullable(),
  isActive: z.boolean(),
});
export type AdminRoute = z.infer<typeof adminRouteSchema>;
export const adminRoutesSchema = z.array(adminRouteSchema);

/** POST /admin/routes. Обратная дорога это отдельный маршрут. */
export const createRouteSchema = z
  .object({
    fromCityId: z.uuid().toLowerCase(),
    toCityId: z.uuid().toLowerCase(),
    ...routeFields,
    polyline: routeFields.polyline.default(null),
  })
  .refine(({ fromCityId, toCityId }) => fromCityId !== toCityId, { path: ['toCityId'] });
export type CreateRoute = z.infer<typeof createRouteSchema>;
/** PATCH /admin/routes/{id}. Города не меняются: это был бы другой маршрут. */
export const updateRouteSchema = z
  .object({ ...z.object(routeFields).partial().shape, isActive: z.boolean().optional(), reason })
  .refine(hasChange)
  .refine(hasReason, { path: ['reason'] });
export type UpdateRoute = z.infer<typeof updateRouteSchema>;

export const adminPlaceSchema = z.object({
  id: z.uuid(),
  cityId: z.uuid(),
  name: localizedSchema,
  lat: z.number(),
  lng: z.number(),
  arriveBeforeMin: z.int(),
  activeFrom: instant,
  activeTo: instant.nullable(),
  /** MEET-1: отсюда поедут новые поездки. Остальные нужны только собранным группам. */
  isCurrent: z.boolean(),
});
export type AdminPlace = z.infer<typeof adminPlaceSchema>;
export const adminPlacesSchema = z.array(adminPlaceSchema);

/** POST /admin/meeting-places. Прежнее место города закрывается, MEET-2. */
export const createPlaceSchema = z.object({
  cityId: z.uuid().toLowerCase(),
  name: nameSchema,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  arriveBeforeMin: z.int().min(0).max(120),
});
export type CreatePlace = z.infer<typeof createPlaceSchema>;
/** PATCH /admin/meeting-places/{id}. Только название, MEET-3: strict, чтобы точку не потеряли молча. */
export const updatePlaceSchema = z.strictObject({ name: nameSchema });
export type UpdatePlace = z.infer<typeof updatePlaceSchema>;
