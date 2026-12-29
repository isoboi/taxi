import type { RouteEnd } from '@taxi/shared';
import type { City, MeetingPlace } from '../../generated/prisma/client.js';

export const toRouteEnd = (city: City, place: MeetingPlace): RouteEnd => ({
  cityId: city.id,
  city: { ru: city.nameRu, tg: city.nameTg },
  place: {
    id: place.id,
    name: { ru: place.nameRu, tg: place.nameTg },
    lat: place.lat,
    lng: place.lng,
    arriveBeforeMin: place.arriveBeforeMin,
  },
});
