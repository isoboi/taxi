import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Wait } from 'testcontainers';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
  }
}

/** Одна чистая база на весь запуск. Файлы тестов делают из неё свои копии: test/database.ts */
export default async function setup(project: TestProject) {
  const [container, redis] = await Promise.all([
    new PostgreSqlContainer('postgres:17-alpine')
      // файлы тестов идут рядом, и у каждого свои серверы: обычных 100 соединений не хватает
      .withCommand(['postgres', '-c', 'fsync=off', '-c', 'max_connections=300'])
      .start(),
    new GenericContainer('redis:8-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start(),
  ]);
  const stop = async () => {
    await Promise.all([container.stop(), redis.stop()]);
  };
  try {
    const databaseUrl = container.getConnectionUri();
    execFileSync(
      process.execPath,
      [createRequire(import.meta.url).resolve('prisma/build/index.js'), 'migrate', 'deploy'],
      { env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe' },
    );
    project.provide('databaseUrl', databaseUrl);
    project.provide('redisUrl', `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`);
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}
