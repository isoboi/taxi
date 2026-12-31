import { DOCUMENT } from '@angular/common';
import { computed, effect, inject, Injectable, InjectionToken, signal } from '@angular/core';
import { liveTicketSchema, type StaffEventName, staffEvents } from '@taxi/shared';
import { Subject } from 'rxjs';
import { io } from 'socket.io-client';
import { Api } from './api';
import { Session } from './session';

const RETRY_MS = 5_000;

/** Отдельно, чтобы в тестах подставить связь понарошку. */
export const CONNECT = new InjectionToken<typeof io>('CONNECT', {
  providedIn: 'root',
  factory: () => io,
});

/** Связь с сервером, пока сотрудник вошёл. Событие это только сигнал: данные экран берёт сам. */
@Injectable({ providedIn: 'root' })
export class StaffLive {
  private readonly api = inject(Api);
  private readonly connect = inject(CONNECT);
  private readonly origin = inject(DOCUMENT).location.origin;

  /** Пора обновиться. Приходит и после подключения: пока связи не было, перемены прошли мимо. */
  readonly changed = new Subject<void>();
  /** false: событий не будет, экран спрашивает сам и чаще. */
  readonly isReady = signal(false);

  constructor() {
    const session = inject(Session);
    const staffId = computed(() => session.staff()?.id);
    effect((onCleanup) => {
      if (staffId()) onCleanup(this.open());
    });
  }

  private open(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const socket = this.connect(this.origin, {
      transports: ['websocket'],
      forceNew: true,
      autoConnect: false,
      reconnectionDelayMax: RETRY_MS,
      // пропуск живёт минуту, поэтому на каждое подключение новый
      auth: (done) => {
        this.api.call('POST', '/live', { result: liveTicketSchema }).then(done, () => done({}));
      },
    });
    const lost = () => {
      this.isReady.set(false);
      // сервер отказал или закрыл связь сам: после такого библиотека не переподключается
      if (socket.active) return;
      clearTimeout(timer);
      timer = setTimeout(() => socket.connect(), RETRY_MS);
    };
    socket.on('connect', () => {
      this.isReady.set(true);
      this.changed.next();
    });
    socket.on('disconnect', lost);
    socket.on('connect_error', lost);
    for (const name of Object.keys(staffEvents) as StaffEventName[])
      socket.on(name, () => this.changed.next());
    socket.connect();
    return () => {
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.disconnect();
      this.isReady.set(false);
    };
  }
}
