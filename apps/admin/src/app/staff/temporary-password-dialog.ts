import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import type { StaffAccess } from '@taxi/shared';

/** STAFF-3: пароль виден один раз, поэтому окно закрывается только кнопкой. */
@Component({
  imports: [MatButton, MatDialogModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ t.passwordTitle }}</h2>
    <mat-dialog-content class="form">
      <p>{{ who }}</p>
      <code>{{ data.temporaryPassword }}</code>
      <p class="muted">{{ t.passwordText }}</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (clipboard) {
        <button matButton (click)="copy()">{{ isCopied() ? t.copied : t.copy }}</button>
      }
      <button matButton="filled" mat-dialog-close>{{ close }}</button>
    </mat-dialog-actions>
  `,
  styles: `
    code {
      padding: 16px;
      border-radius: 14px;
      background: var(--well);
      color: var(--text);
      font-size: 24px;
      text-align: center;
      user-select: all;
    }
  `,
})
export class TemporaryPasswordDialog {
  protected readonly data = inject<StaffAccess>(MAT_DIALOG_DATA);
  protected readonly t = adminTexts.staff;
  protected readonly close = adminTexts.close;
  protected readonly who = format(this.t.passwordFor, {
    name: this.data.staff.name,
    login: this.data.staff.login,
  });
  protected readonly isCopied = signal(false);
  // без https браузер буфер обмена не даёт
  protected readonly clipboard = navigator.clipboard as Clipboard | undefined;

  protected async copy(): Promise<void> {
    await this.clipboard?.writeText(this.data.temporaryPassword);
    this.isCopied.set(true);
  }
}
