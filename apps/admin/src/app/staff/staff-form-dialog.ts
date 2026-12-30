import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { adminTexts } from '@taxi/i18n/admin';
import {
  createStaffSchema,
  STAFF_ROLES,
  type StaffAccess,
  staffAccessSchema,
  type StaffRole,
  staffSchema,
  type StaffView,
} from '@taxi/shared';
import { Action } from '../core/action';
import { Api } from '../core/api';

export interface StaffFormData {
  /** undefined: новый сотрудник. */
  staff?: StaffView;
  isSelf: boolean;
}
/** У нового есть временный пароль, у изменённого нет. */
export type StaffFormResult = StaffAccess | { staff: StaffView };

@Component({
  imports: [FormsModule, MatButton, MatDialogModule, MatFormFieldModule, MatInput, MatSelectModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ data.staff ? t.edit : t.add }}</h2>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="form">
        <mat-form-field>
          <mat-label>{{ t.name }}</mat-label>
          <input matInput name="name" maxlength="50" autocomplete="off" [(ngModel)]="name" />
        </mat-form-field>
        @if (!data.staff) {
          <mat-form-field>
            <mat-label>{{ t.login }}</mat-label>
            <input
              matInput
              name="login"
              maxlength="30"
              autocomplete="off"
              autocapitalize="none"
              [(ngModel)]="login"
            />
            <mat-hint>{{ t.loginHint }}</mat-hint>
          </mat-form-field>
        }
        <!-- STAFF-4: с себя роль не снять -->
        <mat-form-field>
          <mat-label>{{ t.role }}</mat-label>
          <mat-select name="role" [disabled]="data.isSelf" [(ngModel)]="role">
            @for (one of roles; track one) {
              <mat-option [value]="one">{{ roleNames[one] }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
        @if (action.error(); as text) {
          <p class="error" role="alert">{{ text }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button matButton type="button" mat-dialog-close [disabled]="action.busy()">
          {{ cancel }}
        </button>
        <button matButton="filled" type="submit" [disabled]="!isReady() || action.busy()">
          {{ save }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
})
export class StaffFormDialog {
  private readonly api = inject(Api);
  private readonly opened = inject<MatDialogRef<StaffFormDialog, StaffFormResult>>(MatDialogRef);
  protected readonly data = inject<StaffFormData>(MAT_DIALOG_DATA);

  protected readonly t = adminTexts.staff;
  protected readonly cancel = adminTexts.cancel;
  protected readonly save = adminTexts.save;
  protected readonly roles = STAFF_ROLES;
  protected readonly roleNames = adminTexts.roles;
  protected readonly name = signal(this.data.staff?.name ?? '');
  protected readonly login = signal(this.data.staff?.login ?? '');
  // роль нового выбирают сами: случайный администратор опаснее лишнего нажатия
  protected readonly role = signal<StaffRole | null>(this.data.staff?.role ?? null);
  protected readonly action = new Action(
    // форму до отправки проверили сами, остаётся только занятый логин
    this.data.staff ? {} : { VALIDATION: this.t.loginTaken },
  );
  private readonly input = computed(() =>
    createStaffSchema.safeParse({ name: this.name(), login: this.login(), role: this.role() }),
  );
  protected readonly isReady = computed(() =>
    this.data.staff ? this.name().trim() !== '' : this.input().success,
  );

  protected submit(): Promise<void> {
    return this.action.run(async () => {
      if (!this.isReady()) return;
      // ответ с временным паролем не должен потеряться из-за случайного нажатия мимо окна
      this.opened.disableClose = true;
      try {
        this.opened.close(await this.send());
      } finally {
        this.opened.disableClose = false;
      }
    });
  }

  private async send(): Promise<StaffFormResult> {
    const { staff } = this.data;
    if (staff) {
      const body = { name: this.name(), role: this.role() ?? staff.role };
      const result = staffSchema;
      return { staff: await this.api.call('PATCH', `/staff/${staff.id}`, { body, result }) };
    }
    const { data } = this.input();
    return this.api.call('POST', '/staff', {
      ...(data && { body: data }),
      result: staffAccessSchema,
    });
  }
}
