import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'prisma/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    hookTimeout: 60_000,
    // база одна на все файлы: рядом со сборкой обычные 0,3 секунды превращаются в несколько
    testTimeout: 20_000,
  },
});
