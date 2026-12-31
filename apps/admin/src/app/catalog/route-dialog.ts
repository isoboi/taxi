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
import { MatSelectModule } from '@angular/material/select';
import { adminTexts } from '@taxi/i18n/admin';
import {
  type AdminCity,
  type AdminRoute,
  adminRouteSchema,
  createRouteSchema,
  parseSomoni,
  somoni,
  updateRouteSchema,
} from '@taxi/shared';
import { firstValueFrom } from 'rxjs';
import { Action } from '../core/action';
import { Api, RepeatKey } from '../core/api';
import { durationText, routeText, wholeCar } from './catalog-texts';
import { closeWith } from './close-with';

/** Новый маршрут целиком, у готового отдельно дорога и отдельно цены. */
export type RouteForm =
  { part: 'new'; cities: AdminCity[] } | { part: 'road' | 'prices'; route: AdminRoute };

/** false: передумал. */
export async function editRoute(dialog: MatDialog, data: RouteForm): Promise<boolean> {
  const opened = dialog.open<RouteDialog, RouteForm, true>(RouteDialog, { data, width: '520px' });
  return (await firstValueFrom(opened.afterClosed(), { defaultValue: undefined })) ?? false;
}

@Component({
  imports: [FormsModule, MatButton, MatDialogModule, MatFormFieldModule, MatInput, MatSelectModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ title }}</h2>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="form">
        @if (data.part === 'new') {
          <div class="pair">
            <mat-form-field>
              <mat-label>{{ t.from }}</mat-label>
              <mat-select name="from" [(ngModel)]="from">
                @for (city of data.cities; track city.id) {
                  <mat-option [value]="city.id">{{ city.name.ru }}</mat-option>
                }
              </mat-select>
            </mat-form-field>
            <mat-form-field>
              <mat-label>{{ t.to }}</mat-label>
              <mat-select name="to" [(ngModel)]="to">
                @for (city of data.cities; track city.id) {
                  <mat-option [value]="city.id" [disabled]="city.id === from()">
                    {{ city.name.ru }}
                  </mat-option>
                }
              </mat-select>
            </mat-form-field>
          </div>
          <p class="muted">{{ t.newHint }}</p>
        }
        @if (data.part !== 'prices') {
          <div class="pair">
            <mat-form-field>
              <mat-label>{{ t.distance }}</mat-label>
              <input matInput type="number" min="1" name="distance" [(ngModel)]="distance" />
            </mat-form-field>
            <mat-form-field>
              <mat-label>{{ t.duration }}</mat-label>
              <input matInput type="number" min="1" name="duration" [(ngModel)]="duration" />
              <mat-hint>{{ durationHint() }}</mat-hint>
            </mat-form-field>
          </div>
          <mat-form-field>
            <mat-label>{{ t.line }}</mat-label>
            <textarea
              matInput
              name="line"
              rows="3"
              spellcheck="false"
              [(ngModel)]="line"
            ></textarea>
            <mat-hint>{{ t.lineHint }}</mat-hint>
          </mat-form-field>
        }
        @if (data.part !== 'road') {
          <div class="pair">
            <mat-form-field>
              <mat-label>{{ t.back }}</mat-label>
              <input matInput inputmode="decimal" name="back" [(ngModel)]="back" />
              <span matTextSuffix>{{ t.somoni }}</span>
              <mat-hint>{{ t.moneyHint }}</mat-hint>
            </mat-form-field>
            <mat-form-field>
              <mat-label>{{ t.front }}</mat-label>
              <input matInput inputmode="decimal" name="front" [(ngModel)]="front" />
              <span matTextSuffix>{{ t.somoni }}</span>
            </mat-form-field>
          </div>
          <mat-form-field>
            <mat-label>{{ t.surcharge }}</mat-label>
            <input matInput inputmode="decimal" name="surcharge" [(ngModel)]="surcharge" />
            <span matTextSuffix>{{ t.somoni }}</span>
            <mat-hint>{{ t.surchargeHint }}</mat-hint>
          </mat-form-field>
          <p>
            {{ t.whole }}: <strong>{{ whole() }}</strong>
          </p>
          @if (data.part === 'prices') {
            <p class="muted">{{ t.pricesHint }}</p>
          }
        }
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
    .pair {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
    }
  `,
})
export class RouteDialog {
  private readonly api = inject(Api);
  private readonly opened = inject<MatDialogRef<RouteDialog, true>>(MatDialogRef);
  private readonly repeat = new RepeatKey();
  protected readonly data = inject<RouteForm>(MAT_DIALOG_DATA);
  private readonly route = this.data.part === 'new' ? undefined : this.data.route;

  protected readonly t = adminTexts.catalog;
  protected readonly cancel = adminTexts.cancel;
  protected readonly save = adminTexts.save;
  protected readonly title = this.route ? routeText(this.route) : this.t.addRoute;
  protected readonly from = signal<string | null>(null);
  protected readonly to = signal<string | null>(null);
  protected readonly distance = signal(this.route?.distanceKm ?? null);
  protected readonly duration = signal(this.route?.durationMin ?? null);
  protected readonly line = signal(this.route?.polyline ?? '');
  protected readonly back = signal(money(this.route?.priceBack));
  protected readonly front = signal(money(this.route?.priceFront));
  protected readonly surcharge = signal(money(this.route?.surcharge));
  // остальное форма проверила сама, остаётся только занятая пара городов
  protected readonly action = new Action(this.route ? {} : { VALIDATION: this.t.routeTaken });

  private readonly prices = computed(() => ({
    priceBack: parseSomoni(this.back()),
    priceFront: parseSomoni(this.front()),
    surcharge: parseSomoni(this.surcharge()),
  }));
  protected readonly whole = computed(() => {
    const { priceBack, priceFront } = this.prices();
    return priceBack === null || priceFront === null
      ? '…'
      : `${somoni(wholeCar({ priceBack, priceFront }))} ${this.t.somoni}`;
  });
  protected readonly durationHint = computed(() => {
    const minutes = this.duration();
    return minutes === null ? '' : durationText(minutes);
  });
  /** undefined: заполнено не всё или с ошибкой. */
  protected readonly body = computed(() => {
    const road = {
      distanceKm: this.distance(),
      durationMin: this.duration(),
      polyline: this.line().trim() || null,
    };
    if (this.data.part === 'road') return updateRouteSchema.safeParse(road).data;
    if (this.data.part === 'prices') return updateRouteSchema.safeParse(this.prices()).data;
    const ends = { fromCityId: this.from(), toCityId: this.to() };
    return createRouteSchema.safeParse({ ...ends, ...road, ...this.prices() }).data;
  });

  protected submit(): Promise<void> {
    return this.action.run(async () => {
      const body = this.body();
      if (!body) return;
      await closeWith(this.opened, async () => {
        const result = adminRouteSchema;
        if (this.route) await this.api.call('PATCH', `/routes/${this.route.id}`, { body, result });
        else
          await this.repeat.run(body, (key) =>
            this.api.call('POST', '/routes', { body, key, result }),
          );
        return true;
      });
    });
  }
}

const money = (dirams: number | undefined) => (dirams === undefined ? '' : somoni(dirams));
