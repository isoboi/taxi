import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { MIN_STAFF_PASSWORD, type StaffSessionView, staffSessionSchema } from '@taxi/shared';
import { Action } from '../core/action';
import { Api } from '../core/api';

/** STAFF-2: и первый вход, и смена по желанию. */
@Component({
  selector: 'app-password-form',
  imports: [FormsModule, MatButton, MatFormFieldModule, MatInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="form" (ngSubmit)="submit()">
      <mat-form-field>
        <mat-label>{{ t.current }}</mat-label>
        <input
          matInput
          type="password"
          name="current"
          autocomplete="current-password"
          [(ngModel)]="current"
        />
      </mat-form-field>
      <mat-form-field>
        <mat-label>{{ t.new }}</mat-label>
        <input
          matInput
          type="password"
          name="new"
          autocomplete="new-password"
          [(ngModel)]="fresh"
        />
        <mat-hint>{{ tooShort }}</mat-hint>
      </mat-form-field>
      <mat-form-field>
        <mat-label>{{ t.repeat }}</mat-label>
        <input
          matInput
          type="password"
          name="repeat"
          autocomplete="new-password"
          [(ngModel)]="repeat"
        />
      </mat-form-field>
      @if (problem() ?? action.error(); as text) {
        <p class="error" role="alert">{{ text }}</p>
      }
      <button matButton="filled" type="submit" [disabled]="!isFilled() || action.busy()">
        {{ save }}
      </button>
    </form>
  `,
})
export class PasswordForm {
  private readonly api = inject(Api);
  readonly done = output<StaffSessionView>();

  protected readonly t = adminTexts.password;
  protected readonly save = adminTexts.save;
  protected readonly tooShort = format(this.t.tooShort, { min: MIN_STAFF_PASSWORD });
  protected readonly current = signal('');
  protected readonly fresh = signal('');
  protected readonly repeat = signal('');
  protected readonly problem = signal<string | null>(null);
  protected readonly isFilled = computed(
    () => this.current() !== '' && this.fresh() !== '' && this.repeat() !== '',
  );
  protected readonly action = new Action({ LOGIN_INVALID: this.t.wrong });

  protected async submit(): Promise<void> {
    if (!this.isFilled()) return;
    this.problem.set(this.check());
    if (this.problem()) return;
    await this.action.run(async () => {
      const body = { password: this.current(), newPassword: this.fresh() };
      const view = await this.api.call('POST', '/auth/password', {
        body,
        result: staffSessionSchema,
      });
      this.done.emit(view);
    });
  }

  private check(): string | null {
    if (this.fresh().length < MIN_STAFF_PASSWORD) return this.tooShort;
    if (this.fresh() !== this.repeat()) return this.t.mismatch;
    return this.fresh() === this.current() ? this.t.same : null;
  }
}
