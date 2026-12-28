import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { inject } from 'vitest';
import { PrismaClient } from '../src/generated/prisma/client.js';

const connect = (connectionString: string) =>
  new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

/** Отдельная база с миграциями: файлы тестов идут параллельно и не мешают друг другу. */
export async function createDatabase(): Promise<{ url: string; prisma: PrismaClient }> {
  const template = new URL(inject('databaseUrl'));
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const adminUrl = new URL(template);
  adminUrl.pathname = '/postgres';
  const admin = connect(adminUrl.href);
  await admin.$executeRawUnsafe(
    `CREATE DATABASE "${name}" TEMPLATE "${template.pathname.slice(1)}"`,
  );
  await admin.$disconnect();
  const url = new URL(template);
  url.pathname = `/${name}`;
  return { url: url.href, prisma: connect(url.href) };
}
