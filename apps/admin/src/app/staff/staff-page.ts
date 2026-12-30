import { ChangeDetectionStrategy, Component, computed, inject, resource } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import {
  STAFF_ROLES,
  type StaffAccess,
  staffAccessSchema,
  staffRoleSchema,
  staffSchema,
  type StaffView,
  type UpdateStaff,
} from '@taxi/shared';
import { firstValueFrom } from 'rxjs';
import { z } from 'zod';
import { Action } from '../core/action';
import { Api } from '../core/api';
import { Session } from '../core/session';
import { urlFilters } from '../core/url-filters';
import { Column, DataTable } from '../ui/data-table';
import { Load } from '../ui/load';
import { askReason } from '../ui/reason-dialog';
import { StaffFormDialog, type StaffFormData, type StaffFormResult } from './staff-form-dialog';
import { TemporaryPasswordDialog } from './temporary-password-dialog';

const stateSchema = z.enum(['active', 'new', 'off']);
const filtersSchema = z.object({
  search: z.string().optional().catch(undefined),
  role: staffRoleSchema.optional().catch(undefined),
  state: stateSchema.optional().catch(undefined),
});

const stateOf = ({ isActive, hasTotp }: StaffView): z.infer<typeof stateSchema> =>
  !isActive ? 'off' : hasTotp ? 'active' : 'new';

@Component({
  imports: [Column, DataTable, Load, MatButton, MatFormFieldModule, MatInput, MatSelectModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header>
      <h1>{{ t.title }}</h1>
      <button matButton="filled" (click)="edit()">{{ t.add }}</button>
    </header>
    <div class="filters">
      <mat-form-field subscriptSizing="dynamic">
        <mat-label>{{ t.search }}</mat-label>
        <input
          #search
          matInput
          type="search"
          [value]="filters.value().search ?? ''"
          (input)="filters.set({ search: search.value })"
        />
      </mat-form-field>
      <mat-form-field subscriptSizing="dynamic">
        <mat-label>{{ t.role }}</mat-label>
        <mat-select
          [value]="filters.value().role"
          (valueChange)="filters.set({ role: $event })"
          [placeholder]="t.anyRole"
        >
          <mat-option>{{ t.anyRole }}</mat-option>
          @for (role of roles; track role) {
            <mat-option [value]="role">{{ roleNames[role] }}</mat-option>
          }
        </mat-select>
      </mat-form-field>
      <mat-form-field subscriptSizing="dynamic">
        <mat-label>{{ t.state }}</mat-label>
        <mat-select
          [value]="filters.value().state"
          (valueChange)="filters.set({ state: $event })"
          [placeholder]="t.anyState"
        >
          <mat-option>{{ t.anyState }}</mat-option>
          @for (state of states; track state) {
            <mat-option [value]="state">{{ t.states[state] }}</mat-option>
          }
        </mat-select>
      </mat-form-field>
    </div>
    @if (action.error(); as text) {
      <p class="error" role="alert">{{ text }}</p>
    }
    <section>
      <app-load [source]="list">
        <app-data-table [rows]="rows()">
          <ng-template appColumn="name" [title]="t.name" [rows]="rows()" let-row>
            <strong>{{ row.name }}</strong>
            @if (isSelf(row)) {
              <span class="muted"> ({{ t.you }})</span>
            }
          </ng-template>
          <ng-template appColumn="login" [title]="t.login" [rows]="rows()" let-row>
            {{ row.login }}
          </ng-template>
          <ng-template appColumn="role" [title]="t.role" [rows]="rows()" let-row>
            {{ roleNames[row.role] }}
          </ng-template>
          <ng-template appColumn="state" [title]="t.state" [rows]="rows()" let-row>
            <span class="tag" [class]="stateOf(row)">{{ t.states[stateOf(row)] }}</span>
          </ng-template>
          <ng-template appColumn="actions" [rows]="rows()" let-row>
            <div class="actions">
              <button matButton (click)="edit(row)">{{ t.edit }}</button>
              @if (row.isActive) {
                <button matButton (click)="reset(row)">{{ t.reset }}</button>
                <!-- STAFF-4: себя не выключить -->
                @if (!isSelf(row)) {
                  <button matButton (click)="turnOff(row)">{{ t.off }}</button>
                }
              } @else {
                <button matButton [disabled]="action.busy()" (click)="turnOn(row)">
                  {{ t.on }}
                </button>
              }
            </div>
          </ng-template>
        </app-data-table>
      </app-load>
    </section>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .filters {
      display: flex;
      gap: 16px;

      mat-form-field {
        width: 280px;
      }
    }
    section {
      overflow: hidden;
      border-radius: 22px;
      background: var(--card);
    }
    .actions {
      display: flex;
      justify-content: flex-end;
    }
    .tag {
      padding: 4px 10px;
      border-radius: 9px;
      background: var(--soft);
      font-size: 14px;
      white-space: nowrap;
    }
    .active {
      background: var(--okBg);
      color: var(--okText);
    }
    .new {
      background: var(--waitBg);
      color: var(--waitText);
    }
  `,
})
export class StaffPage {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);
  private readonly session = inject(Session);

  protected readonly t = adminTexts.staff;
  protected readonly roles = STAFF_ROLES;
  protected readonly roleNames = adminTexts.roles;
  protected readonly states = stateSchema.options;
  protected readonly stateOf = stateOf;
  protected readonly action = new Action();
  protected readonly filters = urlFilters(filtersSchema);
  protected readonly list = resource({
    loader: () => this.api.call('GET', '/staff', { result: z.array(staffSchema) }),
  });
  /** Сотрудников десятки, сервер отдаёт всех сразу, отбираем здесь. */
  protected readonly rows = computed(() => {
    const { search = '', role, state } = this.filters.value();
    const text = search.trim().toLowerCase();
    return (this.list.hasValue() ? this.list.value() : []).filter(
      (one) =>
        (!role || one.role === role) &&
        (!state || stateOf(one) === state) &&
        (one.name.toLowerCase().includes(text) || one.login.includes(text)),
    );
  });

  protected isSelf({ id }: StaffView): boolean {
    return this.session.staff()?.id === id;
  }

  protected async edit(staff?: StaffView): Promise<void> {
    const isSelf = staff !== undefined && this.isSelf(staff);
    const data: StaffFormData = { ...(staff && { staff }), isSelf };
    const opened = this.dialog.open<StaffFormDialog, StaffFormData, StaffFormResult>(
      StaffFormDialog,
      { data, width: '480px' },
    );
    const saved = await firstValueFrom(opened.afterClosed(), { defaultValue: undefined });
    if (!saved) return;
    if ('temporaryPassword' in saved) await this.showPassword(saved);
    this.list.reload();
    // своё имя видно ещё и в меню
    if (isSelf) await this.action.run(() => this.session.refresh());
  }

  protected async reset(staff: StaffView): Promise<void> {
    const done = await askReason(this.dialog, {
      title: format(this.t.resetTitle, { name: staff.name }),
      text: `${this.t.resetText}${this.isSelf(staff) ? ` ${this.t.resetSelf}` : ''}`,
      action: this.t.reset,
      run: (reason) =>
        this.api.call('POST', `/staff/${staff.id}/reset`, {
          body: { reason },
          result: staffAccessSchema,
        }),
    });
    if (!done) return;
    // список обновляем после: сбросил себя, значит следующий запрос уведёт на вход
    await this.showPassword(done.result);
    this.list.reload();
  }

  protected async turnOff(staff: StaffView): Promise<void> {
    const done = await askReason(this.dialog, {
      title: format(this.t.offTitle, { name: staff.name }),
      text: this.t.offText,
      action: this.t.off,
      run: (reason) => this.update(staff, { isActive: false, reason }),
    });
    if (done) this.list.reload();
  }

  protected turnOn(staff: StaffView): Promise<void> {
    return this.action.run(async () => {
      await this.update(staff, { isActive: true });
      this.list.reload();
    });
  }

  private update({ id }: StaffView, body: UpdateStaff): Promise<StaffView> {
    return this.api.call('PATCH', `/staff/${id}`, { body, result: staffSchema });
  }

  private async showPassword(data: StaffAccess): Promise<void> {
    const opened = this.dialog.open(TemporaryPasswordDialog, {
      data,
      width: '480px',
      disableClose: true,
    });
    await firstValueFrom(opened.afterClosed(), { defaultValue: undefined });
  }
}
