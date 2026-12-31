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
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { type AdminCity, type AdminPlace, adminPlaceSchema, createPlaceSchema } from '@taxi/shared';
import { firstValueFrom } from 'rxjs';
import { Action } from '../core/action';
import { Api, RepeatKey } from '../core/api';
import { type Point, PointMap } from '../ui/point-map';
import { closeWith } from './close-with';

export interface PlaceForm {
  city: AdminCity;
  /** Действующее место: его сменит новое. */
  current: AdminPlace | undefined;
}

/** false: передумал. */
export async function addPlace(dialog: MatDialog, data: PlaceForm): Promise<boolean> {
  const opened = dialog.open<PlaceDialog, PlaceForm, true>(PlaceDialog, {
    data,
    width: '760px',
    maxWidth: '90vw',
  });
  return (await firstValueFrom(opened.afterClosed(), { defaultValue: undefined })) ?? false;
}

@Component({
  imports: [FormsModule, MatButton, MatDialogModule, MatFormFieldModule, MatInput, PointMap],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ title }}</h2>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="form">
        <div class="pair">
          <mat-form-field>
            <mat-label>{{ t.nameRu }}</mat-label>
            <input matInput name="ru" maxlength="100" autocomplete="off" [(ngModel)]="ru" />
          </mat-form-field>
          <mat-form-field>
            <mat-label>{{ t.nameTg }}</mat-label>
            <input matInput name="tg" maxlength="100" autocomplete="off" [(ngModel)]="tg" />
          </mat-form-field>
        </div>
        <p class="muted">{{ t.pointHint }}</p>
        <app-point-map
          [point]="point()"
          [near]="data.current ?? null"
          [canPick]="true"
          (pick)="put($event)"
        />
        <div class="three">
          <mat-form-field>
            <mat-label>{{ t.lat }}</mat-label>
            <input matInput type="number" step="any" name="lat" [(ngModel)]="lat" />
          </mat-form-field>
          <mat-form-field>
            <mat-label>{{ t.lng }}</mat-label>
            <input matInput type="number" step="any" name="lng" [(ngModel)]="lng" />
          </mat-form-field>
          <mat-form-field>
            <mat-label>{{ t.arrive }}</mat-label>
            <input matInput type="number" min="0" max="120" name="arrive" [(ngModel)]="arrive" />
          </mat-form-field>
        </div>
        @if (action.error(); as text) {
          <p class="error" role="alert">{{ text }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button matButton type="button" mat-dialog-close [disabled]="action.busy()">
          {{ cancel }}
        </button>
        <button matButton="filled" type="submit" [disabled]="!body() || action.busy()">
          {{ save }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    .pair,
    .three {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
    }
    .three {
      grid-template-columns: 1fr 1fr 1fr;
    }
  `,
})
export class PlaceDialog {
  private readonly api = inject(Api);
  private readonly opened = inject<MatDialogRef<PlaceDialog, true>>(MatDialogRef);
  private readonly repeat = new RepeatKey();
  protected readonly data = inject<PlaceForm>(MAT_DIALOG_DATA);

  protected readonly t = adminTexts.catalog;
  protected readonly cancel = adminTexts.cancel;
  protected readonly save = adminTexts.save;
  protected readonly title = format(this.t.newPlaceTitle, { city: this.data.city.name.ru });
  protected readonly ru = signal('');
  protected readonly tg = signal('');
  protected readonly lat = signal<number | null>(null);
  protected readonly lng = signal<number | null>(null);
  protected readonly arrive = signal(this.data.current?.arriveBeforeMin ?? null);
  protected readonly action = new Action();
  /** undefined: заполнено не всё или с ошибкой. */
  protected readonly body = computed(
    () =>
      createPlaceSchema.safeParse({
        cityId: this.data.city.id,
        name: { ru: this.ru(), tg: this.tg() },
        lat: this.lat(),
        lng: this.lng(),
        arriveBeforeMin: this.arrive(),
      }).data,
  );
  /** Метка появляется, когда обе координаты похожи на правду. */
  protected readonly point = computed((): Point | null => {
    const parsed = createPlaceSchema
      .pick({ lat: true, lng: true })
      .safeParse({ lat: this.lat(), lng: this.lng() });
    return parsed.data ?? null;
  });

  protected put({ lat, lng }: Point): void {
    this.lat.set(lat);
    this.lng.set(lng);
  }

  protected submit(): Promise<void> {
    return this.action.run(async () => {
      const body = this.body();
      if (!body) return;
      await closeWith(this.opened, async () => {
        await this.repeat.run(body, (key) =>
          this.api.call('POST', '/meeting-places', { body, key, result: adminPlaceSchema }),
        );
        return true;
      });
    });
  }
}
