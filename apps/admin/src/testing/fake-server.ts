import { type HttpInterceptorFn, HttpResponse, HttpErrorResponse } from '@angular/common/http';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { Router } from '@angular/router';
import { ERROR_STATUS, type ErrorCode, type StaffRole, type StaffStep } from '@taxi/shared';
import { defer, of, throwError } from 'rxjs';
import { App } from '../app/app';
import { appConfig } from '../app/app.config';
import { CONNECT } from '../app/core/staff-live';

export interface Sent {
  method: string;
  path: string;
  body: unknown;
  /** Idempotency-Key */
  key?: string | null;
}
type Answer = object | null | ErrorCode | 'DOWN' | { code: ErrorCode; details: object };

/** Сервер понарошку: ответ на «GET /staff» можно поменять посреди теста. */
export function fakeServer(answers: Record<string, Answer | ((sent: Sent) => Answer)>) {
  const sent: Sent[] = [];
  const refuse = (code: ErrorCode, details = {}) =>
    throwError(
      () =>
        new HttpErrorResponse({
          status: ERROR_STATUS[code],
          error: { code, message: 'для журнала', details },
        }),
    );
  /** Спрашивает каждая страница. Тесту это неважно, пока он сам не дал ответ. */
  const quiet: Record<string, Answer> = { 'GET /sos': { items: [], nextCursor: null } };
  const interceptor: HttpInterceptorFn = ({ method, url, body, headers }) =>
    defer(() => {
      const request = {
        method,
        path: url.replace('/v1/admin', ''),
        body,
        key: headers.get('Idempotency-Key'),
      };
      const name = `${method} ${request.path}`;
      const found = name in answers ? answers[name] : quiet[name];
      if (name in answers || !(name in quiet)) sent.push(request);
      const answer = typeof found === 'function' ? found(request) : found;
      if (answer === undefined) throw new Error(`Нет ответа на ${method} ${request.path}`);
      if (answer === 'DOWN') return throwError(() => new HttpErrorResponse({ status: 0 }));
      if (typeof answer === 'string') return refuse(answer as ErrorCode);
      if (answer && 'code' in answer && 'details' in answer)
        return refuse(answer.code as ErrorCode, answer.details as object);
      return of(new HttpResponse({ status: 200, body: answer }));
    });
  return { answers, sent, interceptor, socket: fakeSocket() };
}

/** Связь понарошку: событие отправляет сам тест. */
function fakeSocket() {
  const listeners = new Map<string, (data?: unknown) => void>();
  return {
    active: true,
    connects: 0,
    options: {} as { auth?: (done: (data: object) => void) => void },
    on(name: string, listener: (data?: unknown) => void) {
      listeners.set(name, listener);
    },
    connect() {
      this.connects++;
    },
    disconnect: () => undefined,
    removeAllListeners: () => listeners.clear(),
    fire: (name: string, data?: unknown) => listeners.get(name)?.(data),
    isOpen: () => listeners.size > 0,
  };
}
export type FakeServer = ReturnType<typeof fakeServer>;

let ids = 0;
export const worker = (role: StaffRole, extra: object = {}) => ({
  id: `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
  login: `login${ids}`,
  name: `Сотрудник ${ids}`,
  role,
  isActive: true,
  hasTotp: true,
  createdAt: '2030-01-10T07:00:00.000Z',
  ...extra,
});
export const session = (staff: object, next: StaffStep = null) => ({
  staff,
  next,
  expiresAt: '2030-01-10T19:00:00.000Z',
});

/** Вся админка целиком, как в main.ts, только сервер понарошку. */
export async function openAdmin(server: FakeServer, url: string) {
  TestBed.configureTestingModule({
    providers: [
      ...appConfig.providers,
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      provideHttpClient(withInterceptors([server.interceptor])),
      {
        provide: CONNECT,
        useValue: (_: string, options: object) => Object.assign(server.socket, { options }),
      },
    ],
  });
  const fixture = TestBed.createComponent(App);
  const root = document.body;
  const router = TestBed.inject(Router);
  const settle = async () => {
    // ответ сервера, переход и перерисовка идут друг за другом
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await fixture.whenStable();
    }
  };
  const go = async (to: string) => {
    await router.navigateByUrl(to);
    await settle();
  };
  await go(url);

  const button = (name: string, within: Element = root) => {
    const found = [...within.querySelectorAll('button, a')].filter(
      (one) => one.textContent.trim() === name,
    );
    const last = found.at(-1);
    if (!last) throw new Error(`Нет кнопки «${name}»`);
    return last as HTMLButtonElement;
  };
  return {
    router,
    settle,
    go,
    button,
    text: () => root.textContent.replace(/\s+/g, ' '),
    has: (name: string) =>
      [...root.querySelectorAll('button, a')].some((one) => one.textContent.trim() === name),
    row: (name: string) => {
      const found = [...root.querySelectorAll('tr')].find((one) => one.textContent.includes(name));
      if (!found) throw new Error(`Нет строки «${name}»`);
      return found;
    },
    click: async (name: string, within?: Element) => {
      button(name, within).click();
      await settle();
    },
    type: async (name: string, value: string) => {
      const field = root.querySelector<HTMLInputElement>(`[name="${name}"]`);
      if (!field) throw new Error(`Нет поля ${name}`);
      field.value = value;
      field.dispatchEvent(new Event('input'));
      await settle();
    },
  };
}
