import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { Router } from '@angular/router';
import { adminTexts } from '@taxi/i18n/admin';
import { type StaffSessionView, staffSessionSchema } from '@taxi/shared';
import { Action } from '../core/action';
import { Api } from '../core/api';
import { Session } from '../core/session';
import { PasswordForm } from './password-form';
import { TotpForm } from './totp-form';
import { TotpSetup } from './totp-setup';

/** Один адрес на все шаги: какой показать, говорит сервер. Обновил страницу: шаг тот же. */
@Component({
  imports: [
    FormsModule,
    MatButton,
    MatFormFieldModule,
    MatInput,
    PasswordForm,
    TotpForm,
    TotpSetup,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="form">
      <h1>{{ title() }}</h1>
      @switch (step()) {
        @case ('login') {
          <form class="form" (ngSubmit)="submit()">
            <mat-form-field>
              <mat-label>{{ t.login.login }}</mat-label>
              <input
                matInput
                name="login"
                autocomplete="username"
                autocapitalize="none"
                [(ngModel)]="login"
              />
            </mat-form-field>
            <mat-form-field>
              <mat-label>{{ t.login.password }}</mat-label>
              <input
                matInput
                type="password"
                name="password"
                autocomplete="current-password"
                [(ngModel)]="password"
              />
            </mat-form-field>
            @if (action.error(); as text) {
              <p class="error" role="alert">{{ text }}</p>
            }
            <!-- пустые поля не проверяем: подставленное браузером до первого нажатия не видно -->
            <button matButton="filled" type="submit" [disabled]="action.busy()">
              {{ t.login.submit }}
            </button>
          </form>
        }
        @case ('password') {
          <p class="muted">{{ t.password.firstText }}</p>
          <app-password-form (done)="enter($event)" />
        }
        @case ('totp_setup') {
          <app-totp-setup (done)="enter($event)" />
        }
        @case ('totp') {
          <p class="muted">{{ t.totp.text }}</p>
          <app-totp-form (done)="enter($event)" />
        }
      }
      @if (step() !== 'login') {
        @if (leaving.error(); as text) {
          <p class="error" role="alert">{{ text }}</p>
        }
        <button matButton type="button" [disabled]="leaving.busy()" (click)="startOver()">
          {{ t.login.startOver }}
        </button>
      }
    </main>
  `,
  styles: `
    main {
      box-sizing: border-box;
      width: 440px;
      margin: 0 auto;
      padding: 32px;
      border-radius: 22px;
      background: var(--card);
    }
    :host {
      display: block;
      padding: 64px 0;
    }
  `,
})
export class LoginPage {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly session = inject(Session);
  /** Куда вернуться. Приходит из адреса. */
  readonly next = input<string>();

  protected readonly t = adminTexts;
  protected readonly login = signal('');
  protected readonly password = signal('');
  protected readonly action = new Action();
  protected readonly leaving = new Action();
  protected readonly step = computed(() => this.session.view()?.next ?? 'login');
  protected readonly title = computed(
    () =>
      ({
        login: this.t.login.title,
        password: this.t.password.firstTitle,
        totp_setup: this.t.totp.setupTitle,
        totp: this.t.totp.title,
      })[this.step()],
  );

  protected submit(): Promise<void> {
    return this.action.run(async () => {
      if (!this.login().trim() || !this.password()) return;
      const body = { login: this.login(), password: this.password() };
      const view = await this.api.call('POST', '/auth/login', { body, result: staffSessionSchema });
      this.password.set('');
      await this.enter(view);
    });
  }

  protected async enter(view: StaffSessionView): Promise<void> {
    this.session.set(view);
    if (view.next !== null) return;
    const next = this.next();
    // чужой адрес в ссылке не должен увести с админки
    await this.router.navigateByUrl(next && /^\/(?![/\\])/.test(next) ? next : '/');
  }

  protected startOver(): Promise<void> {
    return this.leaving.run(() => this.session.logout());
  }
}
