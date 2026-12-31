import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  resource,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  type MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { type AdminTrip, adminDriversPageSchema, type AssignDriver } from '@taxi/shared';
import { firstValueFrom } from 'rxjs';
import { z } from 'zod';
import { closeWith } from '../catalog/close-with';
import { Action } from '../core/action';
import { Api } from '../core/api';
import { carText } from '../drivers/driver-texts';
import { Load } from '../ui/load';
import { ASSIGN_ERRORS } from './trip-texts';

const TYPING_MS = 300;

/** NODRV-6. false: передумал. */
export async function assignDriver(dialog: MatDialog, trip: AdminTrip): Promise<boolean> {
  const opened = dialog.open<AssignDialog, AdminTrip, true>(AssignDialog, {
    data: trip,
    width: '560px',
  });
  return (await firstValueFrom(opened.afterClosed(), { defaultValue: undefined })) ?? false;
}

@Component({
  imports: [FormsModule, Load, MatButton, MatDialogModule, MatFormFieldModule, MatInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ title }}</h2>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="form">
        <p>{{ text }}</p>
        <mat-form-field subscriptSizing="dynamic">
          <mat-label>{{ t.driverSearch }}</mat-label>
          <input
            #field
            matInput
            type="search"
            name="driver"
            maxlength="50"
            cdkFocusInitial
            (input)="type(field.value)"
          />
        </mat-form-field>
        <app-load [source]="list">
          <ul [attr.aria-label]="t.driverList">
            @for (one of drivers(); track one.id) {
              <li>
                <button
                  type="button"
                  [class.chosen]="one.id === chosen()"
                  [attr.aria-pressed]="one.id === chosen()"
                  [disabled]="one.closedBy !== null"
                  (click)="chosen.set(one.id)"
                >
                  <strong>{{ one.name }}</strong>
                  <span>{{ one.phone }}</span>
                  <span>{{ car(one) }}</span>
                  @if (one.closedBy; as why) {
                    <span class="tag rejected">{{ t.closed[why] }}</span>
                  }
                </button>
              </li>
            } @empty {
              <li class="muted">{{ common.table.empty }}</li>
            }
          </ul>
        </app-load>
        @if (trip.driver) {
          <mat-form-field>
            <mat-label>{{ t.replaceReason }}</mat-label>
            <input matInput name="reason" maxlength="300" required [(ngModel)]="reason" />
            <mat-hint>{{ common.reason.hint }}</mat-hint>
          </mat-form-field>
        }
        @if (action.error(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button matButton type="button" mat-dialog-close [disabled]="action.busy()">
          {{ common.cancel }}
        </button>
        <button matButton="filled" type="submit" [disabled]="!body() || action.busy()">
          {{ title }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    ul {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: 280px;
      margin: 0;
      padding: 0;
      overflow-y: auto;
      list-style: none;
    }
    li button {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 12px;
      width: 100%;
      padding: 12px 16px;
      border: 2px solid var(--line);
      border-radius: 14px;
      background: var(--card);
      color: var(--text);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    li button:disabled {
      color: var(--muted);
      cursor: default;
    }
    li button.chosen {
      border-color: var(--selected);
    }
  `,
})
export class AssignDialog {
  private readonly api = inject(Api);
  private readonly opened = inject<MatDialogRef<AssignDialog, true>>(MatDialogRef);
  private typing: ReturnType<typeof setTimeout> | undefined;

  protected readonly trip = inject<AdminTrip>(MAT_DIALOG_DATA);
  protected readonly t = adminTexts.trips;
  protected readonly common = adminTexts;
  protected readonly car = carText;
  protected readonly title = this.trip.driver ? this.t.replace : this.t.assign;
  protected readonly text = this.trip.driver
    ? format(this.t.replaceText, { name: this.trip.driver.name })
    : this.t.assignText;

  protected readonly action = new Action(ASSIGN_ERRORS);
  protected readonly search = signal('');
  protected readonly reason = signal('');
  protected readonly chosen = signal<string | null>(null);
  protected readonly list = resource({
    params: () => ({ status: 'approved', search: this.search() }),
    loader: ({ params }) =>
      this.api.call('GET', '/drivers', { query: params, result: adminDriversPageSchema }),
  });
  protected readonly drivers = computed(() =>
    this.list.hasValue()
      ? this.list.value().items.filter(({ id }) => id !== this.trip.driver?.id)
      : [],
  );
  /** null: ещё не всё выбрано. */
  protected readonly body = computed((): AssignDriver | null => {
    const [driverId, reason] = [this.chosen(), this.reason().trim()];
    // выбранного не видно в списке: назначать вслепую нельзя
    if (!driverId || !this.drivers().some(({ id }) => id === driverId)) return null;
    const { driver } = this.trip;
    if (!driver) return { driverId, currentDriverId: null };
    return reason ? { driverId, currentDriverId: driver.id, reason } : null;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.typing));
  }

  protected type(search: string): void {
    clearTimeout(this.typing);
    this.typing = setTimeout(() => this.search.set(search.trim()), TYPING_MS);
  }

  protected submit(): Promise<void> {
    return this.action.run(async () => {
      const body = this.body();
      if (!body) return;
      await closeWith(this.opened, async () => {
        const path = `/trips/${this.trip.id}/assign-driver`;
        await this.api.call('POST', path, { body, result: z.null() });
        return true as const;
      });
    });
  }
}
