import { hashPassword } from '../src/common/password.js';
import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';
import * as data from './seed-data.js';

const DAY = 24 * 60 * 60 * 1000;

export interface SeedOptions {
  adminPassword: string;
  /** Вымышленные водители и пассажиры. На боевом сервере их быть не должно. */
  withDevData: boolean;
  now: Date;
}

/** Только добавляет недостающее: цены и настройки, изменённые в админке, не перезаписывает. */
export async function seed(prisma: PrismaClient, options: SeedOptions): Promise<void> {
  const adminId = data.id(4, 1);
  const passwordHash = await hashPassword(options.adminPassword);

  await prisma.$transaction(async (tx) => {
    const skipDuplicates = true;
    await tx.city.createMany({ data: data.cities, skipDuplicates });
    await tx.meetingPlace.createMany({ data: data.meetingPlaces, skipDuplicates });
    await tx.route.createMany({ data: data.routes, skipDuplicates });
    await tx.setting.createMany({
      data: Object.entries(data.settings).map(([key, value]) => ({
        key,
        value: value ?? Prisma.JsonNull,
      })),
      skipDuplicates,
    });
    await tx.staff.createMany({
      data: [
        { id: adminId, login: 'admin', name: 'Главный администратор', passwordHash, role: 'admin' },
      ],
      skipDuplicates,
    });
    await tx.commissionRule.createMany({
      data: [
        {
          id: data.id(5, 1),
          scope: 'general',
          rate: 0,
          startsAt: options.now,
          createdById: adminId,
        },
      ],
      skipDuplicates,
    });
    if (options.withDevData) await seedPeople(tx, options.now);
  });
}

async function seedPeople(tx: Prisma.TransactionClient, now: Date): Promise<void> {
  const skipDuplicates = true;
  // код 00 операторам не выдан: SMS из разработки не уйдёт настоящему человеку
  const phone = (n: number) => `+99200${String(n).padStart(7, '0')}`;

  await tx.user.createMany({
    data: [
      ...data.driverNames.map((name, i) => ({
        id: data.id(6, i + 1),
        name,
        phone: phone(i + 1),
      })),
      ...data.passengerNames.map((name, i) => ({
        id: data.id(7, i + 1),
        name,
        phone: phone(101 + i),
        language: i % 2 ? ('tg' as const) : ('ru' as const),
      })),
    ],
    skipDuplicates,
  });

  // 1–8 одобрены, 9 на проверке, 10 одобрен, но заблокирован
  const drivers = data.driverNames.map((_, i) => ({
    n: i + 1,
    id: data.id(8, i + 1),
    status: i === 8 ? ('pending' as const) : ('approved' as const),
  }));
  await tx.driver.createMany({
    data: drivers.map(({ n, id, status }) => ({
      id,
      userId: data.id(6, n),
      status,
      approvedAt: status === 'approved' ? now : null,
    })),
    skipDuplicates,
  });
  await tx.vehicle.createMany({
    data: drivers.map(({ n, id }) => ({
      id: data.id(9, n),
      driverId: id,
      plate: `TEST${String(n).padStart(2, '0')}`,
      model: n % 2 ? 'Toyota Camry' : 'Opel Astra',
      color: n % 2 ? 'белый' : 'серебристый',
    })),
    skipDuplicates,
  });

  const types = [
    'passport',
    'driver_license',
    'taxi_license',
    'vehicle_docs',
    'selfie',
    'vehicle_photo',
  ] as const;
  await tx.driverDocument.createMany({
    data: drivers.flatMap(({ n, id, status }) =>
      types.map((type, t) => ({
        id: data.id(10, n * 100 + t),
        driverId: id,
        ...((type === 'vehicle_docs' || type === 'vehicle_photo') && { vehicleId: data.id(9, n) }),
        type,
        // самих файлов нет: просмотр документа в разработке ответит «не найдено»
        fileKey: `dev/${n}/${type}`,
        expiresAt:
          type === 'selfie' || type === 'vehicle_photo'
            ? null
            : new Date(now.getTime() + 365 * DAY),
        status,
      })),
    ),
    skipDuplicates,
  });

  await tx.driverBlock.createMany({
    data: [
      {
        id: data.id(11, 1),
        driverId: data.id(8, 10),
        reason: 'Пример блокировки для разработки',
        startsAt: now,
        endsAt: new Date(now.getTime() + Number(data.settings.block_days) * DAY),
      },
    ],
    skipDuplicates,
  });
}
