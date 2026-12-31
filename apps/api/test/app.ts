import 'reflect-metadata';
import type { ModuleMetadata } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { Clock } from '../src/common/clock.js';
import { configureApp } from '../src/configure-app.js';

export class TestClock extends Clock {
  constructor(private current = new Date('2026-12-28T05:00:00Z')) {
    super();
  }

  override now(): Date {
    return new Date(this.current);
  }

  set(at: Date): void {
    this.current = at;
  }
}

export const testEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://user:secret@127.0.0.1:1/none',
  REDIS_URL: 'redis://127.0.0.1:1',
  TRUST_PROXY_HOPS: '0',
  API_URL: 'http://localhost:3000',
  ADMIN_URL: 'http://localhost:4200',
  JWT_SECRET: 'test-user',
  STAFF_JWT_SECRET: 'test-staff',
  FILES_KEY: Buffer.alloc(32, 1).toString('base64'),
  FILES_DIR: '/tmp/files',
  OTP_PROVIDER: 'console',
  SMS_PROVIDER: 'console',
  PUSH_PROVIDER: 'console',
  MAP_STYLE_URL: '',
};

/** Настоящий сервер на свободном порту: те же адреса, ошибки и CORS, что в main.ts. */
export async function startApp(
  env: Partial<typeof testEnv>,
  metadata: Pick<ModuleMetadata, 'controllers' | 'providers'> = {},
) {
  for (const [key, value] of Object.entries({ ...testEnv, ...env })) vi.stubEnv(key, value);
  const clock = new TestClock();
  try {
    const module = await Test.createTestingModule({ imports: [AppModule], ...metadata })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    const app = module.createNestApplication<NestExpressApplication>();
    const logs: string[] = [];
    const write = (message: unknown) => void logs.push(String(message));
    app.useLogger({ log: write, error: write, warn: write });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl();
    return {
      app,
      clock,
      logs,
      fetch: (path: string, init?: RequestInit) => fetch(url + path, init),
    };
  } finally {
    vi.unstubAllEnvs();
  }
}
