import { Injectable, Logger } from '@nestjs/common';
import {
  type LiveEventData,
  type LiveEventName,
  roomOf,
  type StaffEventData,
  type StaffEventName,
  type Watch,
} from '@taxi/shared';
import type { Server } from 'socket.io';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from './prisma.service.js';

type Tx = Prisma.TransactionClient;
interface LiveEvent {
  room: string;
  name: LiveEventName | StaffEventName;
  data: object;
}

export const userRoom = (userId: string) => `user:${userId}`;
export const sessionRoom = (sessionId: string) => `session:${sessionId}`;
/** Все сотрудники сразу, один сотрудник и один его вход. */
export const STAFF_ROOM = 'staff';
export const workerRoom = (staffId: string) => `staff:${staffId}`;

/** События для открытых экранов. Уходят только после сохранения: отменённое никто не увидит. */
@Injectable()
export class LiveService {
  private readonly logger = new Logger(LiveService.name);
  private readonly pending = new WeakMap<Tx, Map<string, LiveEvent>>();
  private server: Server | undefined;

  constructor(private readonly prisma: PrismaService) {}

  attach(server: Server): void {
    this.server = server;
  }

  /** Транзакция, события которой отправятся, когда она сохранится. */
  async transaction<Result>(action: (tx: Tx) => Promise<Result>): Promise<Result> {
    const events = new Map<string, LiveEvent>();
    const result = await this.prisma.$transaction((tx) => {
      this.pending.set(tx, events);
      return action(tx);
    });
    for (const { room, name, data } of events.values())
      this.safely(() => this.server?.to(room).emit(name, data));
    return result;
  }

  toWatchers<Name extends LiveEventName>(
    tx: Tx,
    watch: Watch,
    name: Name,
    data: LiveEventData<Name>,
  ): void {
    this.add(tx, { room: roomOf(watch), name, data });
  }

  toUser<Name extends LiveEventName>(
    tx: Tx,
    userId: string,
    name: Name,
    data: LiveEventData<Name>,
  ): void {
    this.add(tx, { room: userRoom(userId), name, data });
  }

  toStaff<Name extends StaffEventName>(tx: Tx, name: Name, data: StaffEventData<Name>): void {
    this.add(tx, { room: STAFF_ROOM, name, data });
  }

  /** Вход закрыт: связь рвём сразу, иначе события шли бы до закрытия приложения. */
  disconnect(room: string): void {
    this.safely(() => {
      // сначала свои: остальным серверам передаёт Redis, а он может не отвечать
      this.server?.local.in(room).disconnectSockets(true);
      this.server?.in(room).disconnectSockets(true);
    });
  }

  private add(tx: Tx, event: LiveEvent): void {
    // транзакцию открыли мимо transaction(): события нет, экран узнает из своего опроса
    // одно действие меняет поездку несколько раз, а экрану хватит одного сигнала
    this.pending.get(tx)?.set(JSON.stringify(event), event);
  }

  /** Данные уже сохранены: сбой отправки не должен стать ошибкой для человека. */
  private safely(send: () => unknown): void {
    try {
      send();
    } catch (error) {
      this.logger.error(`Событие не ушло: ${String(error)}`);
    }
  }
}
