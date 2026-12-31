import { ChangeDetectionStrategy, Component, computed, inject, resource } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { adminTexts } from '@taxi/i18n/admin';
import { type AdminRoute, adminRoutesSchema, somoni } from '@taxi/shared';
import { Api } from '../core/api';
import { Session } from '../core/session';
import { Column, DataTable } from '../ui/data-table';
import { Load } from '../ui/load';
import { routeText, wholeCar } from './catalog-texts';
import { editRoute } from './route-dialog';

@Component({
  imports: [Column, DataTable, Load, MatButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header>
      <h1>{{ t.prices }}</h1>
      <!-- PRICE-2 -->
      <p class="muted">{{ t.pricesText }}</p>
    </header>
    <section>
      <app-load [source]="list">
        <app-data-table [rows]="rows()">
          <ng-template appColumn="route" [title]="t.route" [rows]="rows()" let-row>
            <strong>{{ routeText(row) }}</strong>
            @if (!row.isActive) {
              <span class="tag">{{ t.states.off }}</span>
            }
          </ng-template>
          <ng-template appColumn="back" [title]="t.back" [rows]="rows()" let-row>
            {{ somoni(row.priceBack) }}
          </ng-template>
          <ng-template appColumn="front" [title]="t.front" [rows]="rows()" let-row>
            {{ somoni(row.priceFront) }}
          </ng-template>
          <ng-template appColumn="surcharge" [title]="t.surcharge" [rows]="rows()" let-row>
            {{ somoni(row.surcharge) }}
          </ng-template>
          <ng-template appColumn="whole" [title]="t.whole" [rows]="rows()" let-row>
            {{ somoni(wholeCar(row)) }}
          </ng-template>
          @if (canEdit()) {
            <ng-template appColumn="actions" [rows]="rows()" let-row>
              <button matButton (click)="edit(row)">{{ t.edit }}</button>
            </ng-template>
          }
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
    header p {
      margin: 8px 0 0;
    }
    section {
      overflow: hidden;
      border-radius: 22px;
      background: var(--card);
    }
    .tag {
      margin-left: 8px;
    }
  `,
})
export class PricesPage {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);

  protected readonly t = adminTexts.catalog;
  protected readonly routeText = routeText;
  protected readonly wholeCar = wholeCar;
  protected readonly somoni = somoni;
  protected readonly canEdit = inject(Session).isAdmin;
  protected readonly list = resource({
    loader: () => this.api.call('GET', '/routes', { result: adminRoutesSchema }),
  });
  protected readonly rows = computed(() => (this.list.hasValue() ? this.list.value() : []));

  protected async edit(route: AdminRoute): Promise<void> {
    if (await editRoute(this.dialog, { part: 'prices', route })) this.list.reload();
  }
}
