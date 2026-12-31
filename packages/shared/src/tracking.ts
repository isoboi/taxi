import { z } from 'zod';
import { tripStatusSchema } from './trips.js';

const instant = z.iso.datetime({ offset: true });
export const pointSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export type Point = z.infer<typeof pointSchema>;

/** POST /driver/trips/{id}/locations. Без сети точки копятся и приходят пачкой. */
export const locationsSchema = z.object({
  points: z
    .array(pointSchema.extend({ at: instant }))
    .min(1)
    .max(500),
});
export type Locations = z.infer<typeof locationsSchema>;

/** GET /trips/{id}/track. line: линия дороги большая и не меняется, хватит одного раза. */
export const trackQuerySchema = z.object({
  line: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});
export type TrackQuery = z.infer<typeof trackQuerySchema>;
export const trackSchema = z.object({
  status: tripStatusSchema,
  /** Последнее известное место и когда машина там была. null: не едем или точек ещё нет. */
  position: pointSchema.extend({ at: instant }).nullable(),
  /** Когда приедем. null: поездка закончилась. */
  arrivesAt: instant.nullable(),
  /** Encoded Polyline, 5 знаков. null: линии нет или её не просили. */
  polyline: z.string().nullable(),
  now: instant,
});
export type Track = z.infer<typeof trackSchema>;

/** POST /trips/{id}/share */
export const shareLinkSchema = z.object({ url: z.url() });
export type ShareLink = z.infer<typeof shareLinkSchema>;

/** Encoded Polyline, точность 5 знаков. Обрывок в конце строки отбрасываем. */
export function decodeLine(line: string): Point[] {
  const points: Point[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const next = (): number | null => {
    let value = 0;
    let shift = 0;
    while (index < line.length) {
      const chunk = line.charCodeAt(index++) - 63;
      value |= (chunk & 31) << shift;
      shift += 5;
      if (chunk < 32) return value & 1 ? ~(value >> 1) : value >> 1;
    }
    return null;
  };
  while (index < line.length) {
    const [dLat, dLng] = [next(), next()];
    if (dLat === null || dLng === null) break;
    lat += dLat;
    lng += dLng;
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

/** Какая часть линии осталась: 1 в начале, 0 в конце. null: линии нет. */
export function leftOfLine(line: Point[], { lat, lng }: Point): number | null {
  // на таких расстояниях землю считаем плоской, градус долготы короче градуса широты
  const scale = Math.cos((lat * Math.PI) / 180);
  let total = 0;
  let passed = 0;
  let nearest = Infinity;
  for (const [i, to] of line.entries()) {
    const from = line[i - 1];
    if (!from) continue;
    const dx = (to.lng - from.lng) * scale;
    const dy = to.lat - from.lat;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const px = (lng - from.lng) * scale;
    const py = lat - from.lat;
    const share = Math.min(1, Math.max(0, (px * dx + py * dy) / length ** 2));
    const away = Math.hypot(px - dx * share, py - dy * share);
    if (away < nearest) {
      nearest = away;
      passed = total + length * share;
    }
    total += length;
  }
  return total > 0 ? 1 - passed / total : null;
}
