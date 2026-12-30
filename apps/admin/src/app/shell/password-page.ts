import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { adminTexts } from '@taxi/i18n/admin';
import type { StaffSessionView } from '@taxi/shared';
import { Session } from '../core/session';
import { PasswordForm } from '../login/password-form';

@Component({
  imports: [PasswordForm],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>{{ t.title }}</h1>
    <p class="muted">{{ t.text }}</p>
    <app-password-form (done)="done($event)" />
  `,
  styles: `
    :host {
      display: block;
      width: 440px;
    }
  `,
})
export class PasswordPage {
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly snack = inject(MatSnackBar);
  protected readonly t = adminTexts.password;

  protected async done(view: StaffSessionView): Promise<void> {
    this.session.set(view);
    await this.router.navigateByUrl('/');
    this.snack.open(this.t.done, undefined, { duration: 5000 });
  }
}
