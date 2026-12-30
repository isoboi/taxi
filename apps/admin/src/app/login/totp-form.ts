import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { adminTexts } from '@taxi/i18n/admin';
import { type StaffSessionView, staffSessionSchema } from '@taxi/shared';
import { Action } from '../core/action';
import { Api } from '../core/api';

@Component({
  selector: 'app-totp-form',
  imports: [FormsModule, MatButton, MatFormFieldModule, MatInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="form" (ngSubmit)="submit()">
      <mat-form-field>
        <mat-label>{{ t.code }}</mat-label>
        <input
          matInput
          name="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="7"
          [(ngModel)]="code"
        />
      </mat-form-field>
      @if (action.error(); as text) {
        <p class="error" role="alert">{{ text }}</p>
      }
      <button matButton="filled" type="submit" [disabled]="!digits() || action.busy()">
        {{ t.submit }}
      </button>
    </form>
  `,
})
export class TotpForm {
  private readonly api = inject(Api);
  readonly done = output<StaffSessionView>();

  protected readonly t = adminTexts.totp;
  protected readonly code = signal('');
  protected readonly action = new Action({ LOGIN_INVALID: this.t.wrong });

  /** Приложения показывают код с пробелом посередине, так его и вводят. */
  protected digits(): string | undefined {
    return /^\d{6}$/.exec(this.code().replace(/\s/g, ''))?.[0];
  }

  protected submit(): Promise<void> {
    return this.action.run(async () => {
      const code = this.digits();
      if (!code) return;
      try {
        const call = { body: { code }, result: staffSessionSchema };
        this.done.emit(await this.api.call('POST', '/auth/totp', call));
      } catch (error) {
        // этот код уже не подойдёт, нужен следующий
        this.code.set('');
        throw error;
      }
    });
  }
}
