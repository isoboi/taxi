import 'reflect-metadata';
import './load-env.js';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

// Очереди и таймеры появятся в T-402. Пока процесс сразу завершается: держать его нечему.
const app = await NestFactory.createApplicationContext(AppModule);
app.enableShutdownHooks();
