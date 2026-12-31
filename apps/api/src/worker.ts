import 'reflect-metadata';
import './load-env.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { redact } from '@taxi/shared';
import { AppModule } from './app.module.js';
import { ENV, type Env } from './common/env.js';
import { reportError, startErrorReports, stopErrorReports } from './common/error-reports.js';
import { LiveService } from './common/live.service.js';
import { CleanupService } from './modules/cleanup/cleanup.service.js';
import { NotificationSender } from './modules/notifications/sender.service.js';
import { QuestionsService } from './modules/questions/questions.service.js';
import { createLiveSender } from './modules/realtime/live.adapter.js';
import { BoardingService } from './modules/trips/boarding.service.js';
import { NoDriverService } from './modules/trips/no-driver.service.js';
import { RideConfirmService } from './modules/trips/ride-confirm.service.js';
import { GroupReadyService } from './modules/trips/group-ready.service.js';
import { RidersFoundService } from './modules/trips/riders-found.service.js';
import { TimeOffersService } from './modules/trips/time-offers.service.js';
import { TripTimersService } from './modules/trips/trip-timers.service.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

startErrorReports(process.env.SENTRY_DSN, 'worker');
const app = await NestFactory.createApplicationContext(AppModule, {
  logger: new ConsoleLogger({ json: process.env.NODE_ENV === 'production' }),
});
const logger = new Logger('Worker');
const sender = app.get(NotificationSender);
const riders = app.get(RidersFoundService);
const groups = app.get(GroupReadyService);
const timers = app.get(TripTimersService);
const confirms = app.get(RideConfirmService);
const noDriver = app.get(NoDriverService);
const boarding = app.get(BoardingService);
const offers = app.get(TimeOffersService);
const questions = app.get(QuestionsService);
const cleanup = app.get(CleanupService);
const live = createLiveSender(app.get<Env>(ENV).REDIS_URL);
app.get(LiveService).attach(live.server);
const stop = new AbortController();

/** Работы идут отдельно: застрявшая не держит остальные. Ошибка не останавливает процесс. */
async function every(ms: number, name: string, job: () => Promise<unknown>): Promise<void> {
  while (!stop.signal.aborted) {
    try {
      await job();
    } catch (error) {
      logger.error(redact(`${name}: ${error instanceof Error ? error.message : String(error)}`));
      reportError(error, { job: name });
    }
    await sleep(ms, undefined, { signal: stop.signal }).catch(() => undefined);
  }
}

const jobs = [
  every(2 * SECOND, 'отправка', async () => {
    while (!stop.signal.aborted && (await sender.sendBatch()) > 0);
  }),
  every(MINUTE, 'квитанции', () => sender.checkReceipts()),
  every(MINUTE, 'нашли пассажиров', () => riders.check()),
  every(MINUTE, 'собранные группы', () => groups.check()),
  every(2 * SECOND, 'удержания', () => timers.releaseHolds()),
  every(MINUTE, 'объединение групп', () => timers.mergeAll()),
  every(15 * SECOND, '«Вы едете?»', () => confirms.askDue()),
  every(15 * SECOND, 'нет водителя', () => noDriver.alertDue()),
  every(15 * SECOND, 'выбор без водителя', () => noDriver.askDue()),
  every(15 * SECOND, 'закрытие заявок', () => noDriver.closeDue()),
  every(MINUTE, 'автозавершение', () => boarding.completeForgotten()),
  every(MINUTE, 'другое время', () => offers.offerDue()),
  every(2 * SECOND, 'срок вопросов', () => questions.expireDue()),
  every(2 * SECOND, 'напоминания', () => questions.remindDue()),
  every(HOUR, 'уборка', () => cleanup.run()),
];
logger.log('Уведомления и таймеры работают');

// начатую отправку доводим до конца, иначе после запуска она уйдёт второй раз
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());
await Promise.all(jobs);
live.close();
await app.close();
await stopErrorReports();
