import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { createDatabase } from '../test/database.js';
import { AppModule } from './app.module.js';

afterEach(() => vi.unstubAllEnvs());

async function health(databaseUrl: string) {
  vi.stubEnv('DATABASE_URL', databaseUrl);
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = module.createNestApplication({ logger: false });
  await app.listen(0, '127.0.0.1');
  try {
    const response = await fetch(`${await app.getUrl()}/health`);
    return { status: response.status, body: await response.json() };
  } finally {
    await app.close();
  }
}

it('GET /health отвечает ok, когда база работает', async () => {
  const { url, prisma } = await createDatabase();
  await prisma.$disconnect();
  expect(await health(url)).toEqual({ status: 200, body: { status: 'ok' } });
});

it('GET /health отвечает 503 и не раскрывает причину, когда базы нет', async () => {
  const { status, body } = await health('postgresql://user:secret@127.0.0.1:1/none');
  expect(status).toBe(503);
  expect(JSON.stringify(body)).not.toMatch(/secret|127\.0\.0\.1/);
});
