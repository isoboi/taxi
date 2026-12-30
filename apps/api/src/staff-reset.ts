import 'reflect-metadata';
import './load-env.js';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { StaffService } from './modules/auth/staff.service.js';

// STAFF-3: node dist/staff-reset.js admin
const [login] = process.argv.slice(2);
if (!login) throw new Error('Укажи логин: pnpm --filter @taxi/api staff:reset admin');
const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
try {
  const { temporaryPassword } = await app.get(StaffService).resetByLogin(login);
  console.log(`Временный пароль для ${login}: ${temporaryPassword}`);
  console.log('При входе его нужно сменить и подключить код из приложения заново.');
} finally {
  await app.close();
}
