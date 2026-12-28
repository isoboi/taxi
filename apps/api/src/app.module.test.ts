import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { AppModule } from './app.module.js';

afterEach(() => vi.unstubAllEnvs());

it('без DATABASE_URL сервер не запускается', async () => {
  vi.stubEnv('DATABASE_URL', '');
  const module = Test.createTestingModule({ imports: [AppModule] });
  await expect(module.compile()).rejects.toThrow('DATABASE_URL');
});
