import type { NestExpressApplication } from '@nestjs/platform-express';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import { Server, type ServerOptions } from 'socket.io';
import { ENV, type Env } from '../../common/env.js';

/**
 * Адаптер Socket.IO не ждёт ответа Redis и не ловит его ошибки, а Node от такой ошибки
 * завершается. Без Redis события доходят до тех, кто подключён к этому же серверу.
 */
class QuietRedis extends Redis {
  override sendCommand(...args: Parameters<Redis['sendCommand']>): unknown {
    const result = super.sendCommand(...args);
    Promise.resolve(result).catch(() => undefined);
    return result;
  }
}

/** Связь с остальными серверами через Redis. */
function connectRedis(url: string): [Redis, Redis] {
  const clients: [Redis, Redis] = [
    // старое событие после сбоя никому не нужно, поэтому без очереди
    new QuietRedis(url, { enableOfflineQueue: false }),
    // подписка наоборот ждёт, пока Redis появится
    new QuietRedis(url, { maxRetriesPerRequest: null }),
  ];
  // о сбое уже пишет RedisService
  for (const client of clients) client.on('error', () => undefined);
  return clients;
}

/** Для worker: телефоны к нему не подключаются, события он отдаёт серверам. */
export function createLiveSender(url: string): { server: Server; close: () => void } {
  const clients = connectRedis(url);
  const server = new Server();
  server.adapter(createAdapter(...clients));
  return { server, close: () => clients.forEach((client) => client.disconnect()) };
}

/** События доходят до всех серверов через Redis. */
export class LiveAdapter extends IoAdapter {
  private readonly clients: [Redis, Redis];

  constructor(app: NestExpressApplication) {
    super(app, { maxConcurrentMessages: 10, maxWaitingMessages: 100 });
    this.clients = connectRedis(app.get<Env>(ENV).REDIS_URL);
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, options) as Server;
    server.adapter(createAdapter(...this.clients));
    return server;
  }

  override async dispose(): Promise<void> {
    await super.dispose();
    for (const client of this.clients) client.disconnect();
  }
}
