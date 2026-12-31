import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { adminTexts } from '@taxi/i18n/admin';
import { firstValueFrom } from 'rxjs';
import { Action, type ErrorTexts } from '../core/action';
import { type Phrase, Phrases } from './phrases';

export interface ReasonRequest<Result> {
  title: string;
  /** Что произойдёт. */
  text: string;
  /** Название кнопки: то же действие, а не «Да». */
  action: string;
  /** Окно ждёт ответ. Ошибка видна в нём же, и причину не нужно писать заново. */
  run: (reason: string) => Promise<Result>;
  /** Подпись под полем вместо обычной. */
  hint?: string;
  phrases?: Phrase[];
  /** Название поля вместо «Причина». */
  label?: string;
  maxLength?: number;
  /** Действие не опасное: кнопка обычная. */
  isSafe?: boolean;
  /** Отказы сервера своими словами. */
  errors?: ErrorTexts;
}

/** Опасное действие (docs/09-admin.md): что произойдёт и почему. undefined: передумал. */
export function askReason<Result>(
  dialog: MatDialog,
  data: ReasonRequest<Result>,
): Promise<{ result: Result } | undefined> {
  const opened = dialog.open<ReasonDialog, ReasonRequest<unknown>, { result: Result }>(
    ReasonDialog,
    { data, width: '520px' },
  );
  return firstValueFrom(opened.afterClosed(), { defaultValue: undefined });
}

@Component({
  imports: [FormsModule, MatButton, MatDialogModule, MatFormFieldModule, MatInput, Phrases],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ data.title }}</h2>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="form">
        <p>{{ data.text }}</p>
        <mat-form-field>
          <mat-label>{{ data.label ?? t.reason.label }}</mat-label>
          <textarea
            matInput
            name="reason"
            rows="3"
            [maxlength]="data.maxLength ?? 300"
            cdkFocusInitial
            [(ngModel)]="reason"
          ></textarea>
          <mat-hint>{{ data.hint ?? t.reason.hint }}</mat-hint>
        </mat-form-field>
        @if (data.phrases; as phrases) {
          <app-phrases [phrases]="phrases" (choose)="reason.set($event)" />
        }
        @if (action.error(); as text) {
          <p class="error" role="alert">{{ text }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button matButton type="button" mat-dialog-close [disabled]="action.busy()">
          {{ t.cancel }}
        </button>
        <button
          matButton="filled"
          [class.danger]="!data.isSafe"
          type="submit"
          [disabled]="!reason().trim() || action.busy()"
        >
          {{ data.action }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
})
export class ReasonDialog {
  protected readonly data = inject<ReasonRequest<unknown>>(MAT_DIALOG_DATA);
  private readonly opened = inject<MatDialogRef<ReasonDialog, { result: unknown }>>(MatDialogRef);
  protected readonly t = adminTexts;
  protected readonly reason = signal('');
  protected readonly action = new Action(this.data.errors);

  protected submit(): Promise<void> {
    return this.action.run(async () => {
      if (!this.reason().trim()) return;
      // нажали мимо окна, пока ждали ответ: результат потерялся бы
      this.opened.disableClose = true;
      try {
        this.opened.close({ result: await this.data.run(this.reason().trim()) });
      } finally {
        this.opened.disableClose = false;
      }
    });
  }
}
