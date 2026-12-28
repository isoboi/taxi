import { defineConfig } from 'prisma/config';
import './src/load-env.js';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'tsx prisma/seed.ts' },
  // не env(): он требует адрес даже для generate и validate, а базы при сборке нет
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
