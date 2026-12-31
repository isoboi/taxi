import { computed, inject, Injectable, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { type CanActivateFn, Router } from '@angular/router';
import { type StaffRole, type StaffSessionView, staffSessionSchema } from '@taxi/shared';
import { z } from 'zod';
import { errorText } from './action';
import { Api } from './api';
import { ApiFailure } from './api-failure';

/** Кто вошёл. Права всё равно проверяет сервер, здесь только что показывать. */
@Injectable({ providedIn: 'root' })
export class Session {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);
  private isLoaded = false;

  /** null: не вошёл. next внутри говорит, какой шаг входа остался. */
  readonly view = signal<StaffSessionView | null>(null);
  readonly staff = computed(() => (this.view()?.next === null ? this.view()?.staff : undefined));
  /** Модератор случаи только смотрит. */
  readonly canHelp = computed(() => {
    const role = this.staff()?.role;
    return role === 'dispatcher' || role === 'admin';
  });
  readonly isAdmin = computed(() => this.staff()?.role === 'admin');
  /** Сервер не ответил при открытии страницы: куда вернуться после «Повторить». */
  readonly problem = signal<{ text: string; url: string } | null>(null);

  constructor() {
    this.api.expired.subscribe(() => {
      const wasInside = this.staff() !== undefined;
      this.view.set(null);
      if (!wasInside) return;
      this.dialog.closeAll();
      // после входа человек вернётся туда же, с теми же фильтрами
      void this.router.navigate(['/login'], { queryParams: { next: this.router.url } });
    });
  }

  set(view: StaffSessionView): void {
    this.isLoaded = true;
    this.view.set(view);
  }

  /** Сервер спрашиваем один раз, дальше знаем сами. false: он не ответил. */
  async load(url: string): Promise<boolean> {
    if (this.isLoaded) return true;
    try {
      this.set(await this.fetch());
    } catch (error) {
      if (!(error instanceof ApiFailure) || error.code !== 'UNAUTHORIZED') {
        this.problem.set({ text: errorText(error), url });
        return false;
      }
      this.isLoaded = true;
    }
    this.problem.set(null);
    return true;
  }

  async refresh(): Promise<void> {
    this.set(await this.fetch());
  }

  async logout(): Promise<void> {
    await this.api.call('POST', '/auth/logout', { result: z.null() });
    this.view.set(null);
    await this.router.navigateByUrl('/login');
  }

  private fetch(): Promise<StaffSessionView> {
    return this.api.call('GET', '/auth/me', { result: staffSessionSchema });
  }
}

export const signedIn: CanActivateFn = async (_, { url }) => {
  const [session, router] = [inject(Session), inject(Router)];
  if (!(await session.load(url))) return false;
  if (session.staff()) return true;
  return router.createUrlTree(['/login'], { queryParams: url === '/' ? {} : { next: url } });
};

export const signedOut: CanActivateFn = async (_, { url }) => {
  const [session, router] = [inject(Session), inject(Router)];
  if (!(await session.load(url))) return false;
  return session.staff() ? router.createUrlTree(['/']) : true;
};

/** Чужой раздел не показываем, даже если адрес набрали руками. */
export const forRoles =
  (roles: readonly StaffRole[]): CanActivateFn =>
  () => {
    const [staff, router] = [inject(Session).staff(), inject(Router)];
    return staff && roles.includes(staff.role) ? true : router.createUrlTree(['/']);
  };
