import { DOCUMENT_TYPES } from '@taxi/shared';
import type { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import type { Person } from './people.js';

export type DriverExtra = [
  /** Что изменить в лицензии такси. */
  license?: Partial<Prisma.DriverDocumentCreateManyDriverInput>,
  driver?: Partial<Prisma.DriverUncheckedCreateInput>,
];

let plates = 1000;
/** Проверенный водитель с машиной и всеми документами. */
export async function createDriver(
  prisma: PrismaClient,
  who: Person,
  approvedAt: Date,
  ...[license, driver]: DriverExtra
) {
  const row = await prisma.driver.create({
    data: {
      userId: who.id,
      status: 'approved',
      approvedAt,
      ...driver,
      vehicles: { create: { plate: `${plates++}DT01`, model: 'Toyota Camry', color: 'белый' } },
      documents: {
        create: DOCUMENT_TYPES.map((type) => ({
          type,
          fileKey: 'нет',
          status: 'approved' as const,
          ...(type === 'taxi_license' && license),
        })),
      },
    },
  });
  return { ...who, driverId: row.id };
}
