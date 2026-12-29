import { Controller, Get } from '@nestjs/common';
import type { Catalog, RouteEnd } from '@taxi/shared';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { currentPlace } from './current-place.js';
import { toRouteEnd } from './route-end.js';

@Controller('catalog')
export class CatalogController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  @Get('routes')
  async routes(): Promise<Catalog> {
    const city = { include: { places: currentPlace(this.clock.now()) } };
    const isActive = true;
    const rows = await this.prisma.route.findMany({
      where: { isActive, fromCity: { isActive }, toCity: { isActive } },
      include: { fromCity: city, toCity: city },
      orderBy: { id: 'asc' },
    });
    return {
      routes: rows.flatMap(({ id, priceBack, priceFront, fromCity, toCity }) => {
        const [from, to] = [toEnd(fromCity), toEnd(toCity)];
        // места встречи нет: ехать неоткуда, такой маршрут не предлагаем
        return from && to ? [{ id, from, to, priceBack, priceFront }] : [];
      }),
    };
  }
}

type CityWithPlace = Prisma.CityGetPayload<{ include: { places: true } }>;

function toEnd({ places: [place], ...city }: CityWithPlace): RouteEnd | null {
  return place ? toRouteEnd(city, place) : null;
}
