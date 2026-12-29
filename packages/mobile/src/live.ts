import {
  type LiveEventData,
  type LiveEventName,
  liveEvents,
  roomOf,
  type Watch,
} from '@taxi/shared';
import { io, type Socket } from 'socket.io-client';
import type { Api } from './api';

const RETRY_MS = 10_000;
const ACK_MS = 10_000;

/** 'requests': свои заявки. Их сервер присылает без просьбы. */
export type Topic = Watch | 'requests';
export const topicKey = (topic: Topic) => (topic === 'requests' ? topic : roomOf(topic));

interface Listener {
  onChange: () => void;
  /** true: о переменах сообщит сервер. false: связи нет, экран спрашивает сам. */
  onReady: (ready: boolean) => void;
}
interface Subscription {
  topic: Topic;
  ready: boolean;
  listeners: Set<Listener>;
}

/** Связь с сервером для событий. Нет её: приложение работает как раньше, опросом. */
export class Live {
  private socket: Socket | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private token: string | undefined;
  private renewed = false;
  private readonly subscriptions = new Map<string, Subscription>();

  constructor(private readonly api: Api) {}

  start(): void {
    if (this.socket) return;
    // адрес сервера бывает с /api на конце, а события живут в корне
    const origin = /^https?:\/\/[^/]+/.exec(this.api.options.url)?.[0] ?? this.api.options.url;
    const socket = io(origin, {
      transports: ['websocket'],
      forceNew: true,
      autoConnect: false,
      reconnectionDelayMax: RETRY_MS,
      auth: (done) => done({ token: this.token }),
    });
    this.socket = socket;
    socket.on('connect', () => {
      this.renewed = false;
      for (const one of this.subscriptions.values()) this.ask(one);
    });
    socket.on('disconnect', () => {
      for (const one of this.subscriptions.values()) this.setReady(one, false);
      // сервер закрыл вход сам: после такого библиотека не переподключается
      if (!socket.active) this.renew(socket);
    });
    socket.on('connect_error', ({ message }) => {
      // нет сети: библиотека повторит сама
      if (socket.active) return;
      if (message === 'UNAUTHORIZED') this.renew(socket);
      else this.connectLater(socket);
    });
    for (const name of Object.keys(liveEvents) as LiveEventName[])
      socket.on(name, (data: unknown) => {
        const key = keyOf(name, data);
        if (key)
          for (const { onChange } of this.subscriptions.get(key)?.listeners ?? []) onChange();
      });
    this.connect(socket);
  }

  stop(): void {
    clearTimeout(this.timer);
    const { socket } = this;
    this.socket = null;
    socket?.removeAllListeners();
    socket?.disconnect();
    for (const one of this.subscriptions.values()) this.setReady(one, false);
  }

  /** Слушать, пока экран открыт. Возвращает отписку. */
  watch(topic: Topic, listener: Listener): () => void {
    const key = topicKey(topic);
    let one = this.subscriptions.get(key);
    if (one) {
      one.listeners.add(listener);
      if (one.ready) listener.onReady(true);
    } else {
      one = { topic, ready: false, listeners: new Set([listener]) };
      this.subscriptions.set(key, one);
      if (this.socket?.connected) this.ask(one);
    }
    const { listeners } = one;
    return () => {
      listeners.delete(listener);
      if (listeners.size > 0) return;
      this.subscriptions.delete(key);
      if (topic !== 'requests' && this.socket?.connected) this.socket.emit('unwatch', topic);
    };
  }

  /** stale: этот вход сервер уже не принял, нужен новый. */
  private connect(socket: Socket, stale?: string): void {
    clearTimeout(this.timer);
    this.api.access(stale).then(
      (token) => {
        if (this.socket !== socket) return;
        this.token = token;
        socket.connect();
      },
      () => {
        if (this.socket === socket) this.connectLater(socket);
      },
    );
  }

  /** Вход продлеваем сразу, но один раз подряд: сервер без остановки не спрашиваем. */
  private renew(socket: Socket): void {
    if (this.renewed) return this.connectLater(socket);
    this.renewed = true;
    this.connect(socket, this.token);
  }

  private connectLater(socket: Socket): void {
    this.renewed = false;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(socket), RETRY_MS);
  }

  private ask(one: Subscription): void {
    const { topic } = one;
    const { socket } = this;
    if (topic === 'requests') return this.setReady(one, true);
    socket?.timeout(ACK_MS).emit('watch', topic, (error: Error | null, isAllowed?: unknown) => {
      const isActual =
        socket === this.socket &&
        socket.connected &&
        this.subscriptions.get(topicKey(topic)) === one;
      if (isActual) this.setReady(one, !error && isAllowed === true);
    });
  }

  private setReady(one: Subscription, ready: boolean): void {
    if (one.ready === ready) return;
    one.ready = ready;
    for (const { onReady, onChange } of one.listeners) {
      onReady(ready);
      // пока связи не было, перемены прошли мимо
      if (ready) onChange();
    }
  }
}

/** Событие это только сигнал: по нему узнаём, какому экрану пора обновиться. */
function keyOf(name: LiveEventName, data: unknown): string | null {
  const parsed = liveEvents[name].safeParse(data);
  if (!parsed.success) return null;
  switch (name) {
    case 'request.changed':
      return 'requests';
    case 'trip.changed':
      return topicKey({ kind: 'trip', ...(parsed.data as LiveEventData<'trip.changed'>) });
    case 'cars.changed':
      return topicKey({ kind: 'cars', ...(parsed.data as LiveEventData<'cars.changed'>) });
  }
}
