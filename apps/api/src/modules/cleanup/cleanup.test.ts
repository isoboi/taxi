import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { seed } from '../../../prisma/seed-run.js';
import { TestClock } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import type { PrismaService } from '../../common/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { CleanupService } from './cleanup.service.js';

it('уборка: старше дня удаляем, свежее остаётся', async () => {
  const { prisma } = await createDatabase();
  try {
    const now = new Date('2030-01-10T12:00:00+05:00');
    await seed(prisma, { adminPassword: 'тест', withDevData: false, now });
    const clock = new TestClock(now);
    const old = new Date(now.getTime() - 24 * 60 * 60 * 1000 - 1);
    for (const createdAt of [old, now]) {
      await prisma.otpCode.create({
        data: { phone: '+992000000001', codeHash: 'x', channel: 'sms', expiresAt: now, createdAt },
      });
      const base = { actorId: randomUUID(), requestHash: 'x', statusCode: 200, response: {} };
      await prisma.idempotencyKey.create({ data: { ...base, key: randomUUID(), createdAt } });
    }
    // SAFE-4: путь машины храним track_keep_days
    const route = await prisma.route.findFirstOrThrow({
      include: { fromCity: { include: { places: true } }, toCity: { include: { places: true } } },
    });
    const trip = await prisma.trip.create({
      data: {
        routeId: route.id,
        serviceDate: now,
        windowStart: now,
        windowEnd: now,
        fromPlaceId: route.fromCity.places[0]?.id ?? '',
        toPlaceId: route.toCity.places[0]?.id ?? '',
      },
    });
    const edge = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    for (const recordedAt of [new Date(edge.getTime() - 1), edge])
      await prisma.tripLocation.create({ data: { tripId: trip.id, lat: 40, lng: 69, recordedAt } });
    for (const [token, createdAt] of [
      ['old', new Date(edge.getTime() - 1)],
      ['fresh', edge],
    ] as const)
      await prisma.shareLink.create({ data: { token, tripId: trip.id, createdAt } });
    const db = prisma as PrismaService;
    await new CleanupService(db, clock, new SettingsService(db)).run();
    const left = [await prisma.otpCode.findMany(), await prisma.idempotencyKey.findMany()];
    expect(left.map((rows) => rows.map(({ createdAt }) => createdAt))).toEqual([[now], [now]]);
    expect(await prisma.tripLocation.findMany()).toMatchObject([{ recordedAt: edge }]);
    expect(await prisma.shareLink.findMany()).toMatchObject([{ token: 'fresh' }]);
  } finally {
    await prisma.$disconnect();
  }
});
