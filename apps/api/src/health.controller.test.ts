import { expect, it } from 'vitest';
import { startApp, testEnv } from '../test/app.js';
import { createDatabase } from '../test/database.js';
import { redisUrl } from '../test/redis.js';

async function health(env: Partial<typeof testEnv>) {
  const { app, logs, fetch } = await startApp(env);
  try {
    const response = await fetch('/health');
    return { status: response.status, body: await response.text(), logs: logs.join('\n') };
  } finally {
    await app.close();
  }
}

async function databaseUrl() {
  const { url, prisma } = await createDatabase();
  await prisma.$disconnect();
  return url;
}

it('GET /health отвечает ok, когда база и Redis работают', async () => {
  const result = await health({ DATABASE_URL: await databaseUrl(), REDIS_URL: redisUrl() });
  expect(result).toMatchObject({ status: 200, body: '{"status":"ok"}' });
});

it('без Redis 503, причина только в журнале', async () => {
  const { status, body, logs } = await health({ DATABASE_URL: await databaseUrl() });
  expect(status).toBe(503);
  expect(body).not.toMatch(/Redis|127\.0\.0\.1/);
  expect(logs).toContain('Не отвечает: Redis');
});

it('без базы 503, пароль не виден ни в ответе, ни в журнале', async () => {
  const { status, body, logs } = await health({ REDIS_URL: redisUrl() });
  expect(status).toBe(503);
  expect(logs).toContain('Не отвечает: база');
  expect(body + logs).not.toContain('secret');
});
