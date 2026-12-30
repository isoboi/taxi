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
    const db = prisma as PrismaService;
    await new CleanupService(db, clock, new SettingsService(db)).run();
    const left = [await prisma.otpCode.findMany(), await prisma.idempotencyKey.findMany()];
    expect(left.map((rows) => rows.map(({ createdAt }) => createdAt))).toEqual([[now], [now]]);
  } finally {
    await prisma.$disconnect();
  }
});
