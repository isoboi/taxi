import 'reflect-metadata';
import './load-env.js';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { DutyService } from './common/duty.service.js';
import { ENV, type Env } from './common/env.js';
import { startErrorReports } from './common/error-reports.js';
import { configureApp } from './configure-app.js';

startErrorReports(process.env.SENTRY_DSN, 'api');
const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  logger: new ConsoleLogger({ json: process.env.NODE_ENV === 'production' }),
});
configureApp(app);
await app.listen(app.get<Env>(ENV).PORT);
app.get(DutyService).start();
