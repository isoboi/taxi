import '../src/load-env.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { seed } from './seed-run.js';

const connectionString = process.env.DATABASE_URL;
const adminPassword = process.env.ADMIN_INITIAL_PASSWORD;
if (!connectionString) throw new Error('Не задана DATABASE_URL');
if (!adminPassword) throw new Error('Не задан ADMIN_INITIAL_PASSWORD: пароль сотрудника admin');

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
try {
  const withDevData = process.env.NODE_ENV !== 'production';
  await seed(prisma, { adminPassword, withDevData, now: new Date() });
  console.log(`Начальные данные готовы${withDevData ? ', вместе с людьми для разработки' : ''}`);
} finally {
  await prisma.$disconnect();
}
