import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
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
import type { AdminCity } from '@taxi/shared';
import { firstValueFrom } from 'rxjs';
import { Action } from '../core/action';
import { closeWith } from './close-with';

type Name = AdminCity['name'];

export interface NameRequest {
  title: string;
  name?: Name;
  run: (name: Name) => Promise<unknown>;
}

/** Название на двух языках: города или места встречи. false: передумал. */
export async function askName(dialog: MatDialog, data: NameRequest): Promise<boolean> {
  const opened = dialog.open<NameDialog, NameRequest, true>(NameDialog, { data, width: '480px' });
  return (await firstValueFrom(opened.afterClosed(), { defaultValue: undefined })) ?? false;
}

@Component({
  imports: [FormsModule, MatButton, MatDialogModule, MatFormFieldModule, MatInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ data.title }}</h2>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="form">
        <mat-form-field>
          <mat-label>{{ t.catalog.nameRu }}</mat-label>
          <input matInput name="ru" maxlength="100" autocomplete="off" [(ngModel)]="ru" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ t.catalog.nameTg }}</mat-label>
          <input matInput name="tg" maxlength="100" autocomplete="off" [(ngModel)]="tg" />
        </mat-form-field>
        @if (action.error(); as text) {
          <p class="error" role="alert">{{ text }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button matButton type="button" mat-dialog-close [disabled]="action.busy()">
          {{ t.cancel }}
        </button>
        <button matButton="filled" type="submit" [disabled]="!isReady() || action.busy()">
          {{ t.save }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
})
export class NameDialog {
  protected readonly data = inject<NameRequest>(MAT_DIALOG_DATA);
  private readonly opened = inject<MatDialogRef<NameDialog, true>>(MatDialogRef);
  protected readonly t = adminTexts;
  protected readonly ru = signal(this.data.name?.ru ?? '');
  protected readonly tg = signal(this.data.name?.tg ?? '');
  protected readonly action = new Action();
  protected readonly isReady = computed(() => this.ru().trim() !== '' && this.tg().trim() !== '');

  protected submit(): Promise<void> {
    return this.action.run(async () => {
      if (!this.isReady()) return;
      await closeWith(this.opened, async () => {
        await this.data.run({ ru: this.ru().trim(), tg: this.tg().trim() });
        return true;
      });
    });
  }
}
