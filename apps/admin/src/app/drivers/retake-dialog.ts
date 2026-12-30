import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { adminTexts } from '@taxi/i18n/admin';
import type { AdminDriver, DocumentType } from '@taxi/shared';
import { Action } from '../core/action';
import { Phrases } from '../ui/phrases';
import { documentName, phrases, retakable } from './driver-texts';

export interface Retake {
  type: DocumentType;
  reason: string;
}
export interface RetakeData {
  driver: AdminDriver;
  run: (retake: Retake[]) => Promise<AdminDriver>;
}

/** «Попросить новое фото»: какие и почему, у каждого снимка своя причина. */
@Component({
  imports: [
    FormsModule,
    MatButton,
    MatCheckbox,
    MatDialogModule,
    MatFormFieldModule,
    MatInput,
    Phrases,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ t.retakeTitle }}</h2>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="form">
        <p>{{ t.retakeText }}</p>
        @for (type of types; track type) {
          <section>
            <mat-checkbox
              [name]="type"
              [ngModel]="reasons().has(type)"
              (ngModelChange)="toggle(type)"
              >{{ name(type) }}</mat-checkbox
            >
            @if (reasons().has(type)) {
              <mat-form-field>
                <mat-label>{{ common.reason.label }}</mat-label>
                <input
                  matInput
                  [name]="'reason_' + type"
                  maxlength="300"
                  autocomplete="off"
                  [ngModel]="reasons().get(type)"
                  (ngModelChange)="write(type, $event)"
                />
                <mat-hint>{{ hint }}</mat-hint>
              </mat-form-field>
              <app-phrases [phrases]="ready" (choose)="write(type, $event)" />
            }
          </section>
        }
        @if (action.error(); as text) {
          <p class="error" role="alert">{{ text }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button matButton type="button" mat-dialog-close [disabled]="action.busy()">
          {{ common.cancel }}
        </button>
        <button matButton="filled" type="submit" [disabled]="!isReady() || action.busy()">
          {{ t.retakeSend }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    section {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
  `,
})
export class RetakeDialog {
  private readonly data = inject<RetakeData>(MAT_DIALOG_DATA);
  private readonly opened = inject<MatDialogRef<RetakeDialog, AdminDriver>>(MatDialogRef);
  protected readonly common = adminTexts;
  protected readonly t = adminTexts.drivers;
  protected readonly name = documentName;
  protected readonly types = retakable(this.data.driver).map(({ type }) => type);
  protected readonly ready = phrases('retake', this.data.driver.language);
  protected readonly hint = adminTexts.reason.language[this.data.driver.language];
  protected readonly reasons = signal<ReadonlyMap<DocumentType, string>>(new Map());
  protected readonly isReady = computed(() => {
    const reasons = [...this.reasons().values()];
    return reasons.length > 0 && reasons.every((reason) => reason.trim() !== '');
  });
  protected readonly action = new Action();

  protected toggle(type: DocumentType): void {
    this.reasons.update((reasons) => {
      const next = new Map(reasons);
      if (!next.delete(type)) next.set(type, '');
      return next;
    });
  }

  protected write(type: DocumentType, reason: string): void {
    this.reasons.update((reasons) => new Map(reasons).set(type, reason));
  }

  protected submit(): Promise<void> {
    return this.action.run(async () => {
      if (!this.isReady()) return;
      const retake = [...this.reasons()].map(([type, reason]) => ({ type, reason: reason.trim() }));
      this.opened.disableClose = true;
      try {
        this.opened.close(await this.data.run(retake));
      } finally {
        this.opened.disableClose = false;
      }
    });
  }
}
