import { statfs } from 'node:fs/promises';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Clock } from './clock.js';
import { ENV, type Env } from './env.js';
import { alertDuty, reportError } from './error-reports.js';
import { PrismaService } from './prisma.service.js';

// Пороги наблюдения из docs/12-testing-security.md, раздел 6. Это не правила сервиса, в Setting их нет
const MINUTE = 60 * 1000;
const QUEUE_STUCK_MS = 2 * MINUTE;
const MAX_FAILED_SHARE = 0.02;
const MIN_FREE_DISK = 0.1;
/** Долю ошибок считаем за столько минут. */
const WINDOW = 5;
/** Меньше запросов: один сбой ночью был бы уже больше 2%. */
const MIN_REQUESTS = 50;

interface Count {
  total: number;
  failed: number;
}

/**
 * Раз в минуту смотрит, не пора ли звать дежурного. Работает в api, а не в worker:
 * очередь чаще всего стоит потому, что упал сам worker.
 */
@Injectable()
export class DutyService implements OnModuleDestroy {
  /** По одному счётчику на минуту, последний это текущая. */
  private minutes: Count[] = [{ total: 0, failed: 0 }];
  private timer: NodeJS.Timeout | undefined;
  private readonly jobs = [() => this.checkQueue(), () => this.checkDisk()];

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.check(), MINUTE).unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Проверка другого модуля: правила и настройки остаются у него. */
  watch(job: () => Promise<void>): void {
    this.jobs.push(job);
  }

  countRequest(status: number): void {
    const current = this.minutes.at(-1);
    if (!current) return;
    current.total += 1;
    if (status >= 500) current.failed += 1;
  }

  /** Проверки отдельно: база не отвечает, а о месте на диске всё равно скажем. */
  async check(): Promise<void> {
    this.checkRequests();
    for (const job of this.jobs)
      await job().catch((error: unknown) => reportError(error, { job: 'дежурный' }));
  }

  private checkRequests(): void {
    const total = this.minutes.reduce((sum, one) => sum + one.total, 0);
    const failed = this.minutes.reduce((sum, one) => sum + one.failed, 0);
    this.minutes = [...this.minutes.slice(1 - WINDOW), { total: 0, failed: 0 }];
    if (total >= MIN_REQUESTS && failed / total > MAX_FAILED_SHARE)
      alertDuty('errors', 'Ошибок сервера больше 2% запросов');
  }

  private async checkQueue(): Promise<void> {
    // отложенные на утро и ждущие повтора стоят в будущем, сюда не попадают
    const stuck = await this.prisma.notification.findFirst({
      where: {
        status: 'pending',
        nextAttemptAt: { lt: new Date(this.clock.now().getTime() - QUEUE_STUCK_MS) },
      },
      select: { id: true },
    });
    if (stuck) alertDuty('queue', 'Очередь уведомлений стоит больше 2 минут');
  }

  private async checkDisk(): Promise<void> {
    if ((await this.freeDisk()) < MIN_FREE_DISK)
      alertDuty('disk', 'На диске сервера свободно меньше 10%');
  }

  /** Том с документами лежит на том же диске, что база. */
  protected async freeDisk(): Promise<number> {
    const { bavail, blocks } = await statfs(this.env.FILES_DIR);
    return bavail / blocks;
  }
}
