import { ChangeDetectionStrategy, Component, computed, inject, resource } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import {
  adminCitiesSchema,
  type AdminCity,
  adminCitySchema,
  type AdminRoute,
  adminRouteSchema,
  adminRoutesSchema,
  type UpdateCity,
  type UpdateRoute,
} from '@taxi/shared';
import { Action } from '../core/action';
import { Api, RepeatKey } from '../core/api';
import { Session } from '../core/session';
import { Column, DataTable } from '../ui/data-table';
import { Load } from '../ui/load';
import { askReason } from '../ui/reason-dialog';
import { durationText, routeText } from './catalog-texts';
import { askName } from './name-dialog';
import { editRoute } from './route-dialog';

/** Маршруты и города. Меняет главный администратор, остальные смотрят. */
@Component({
  imports: [Column, DataTable, Load, MatButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (action.error(); as text) {
      <p class="error" role="alert">{{ text }}</p>
    }
    <header>
      <h1>{{ t.routes }}</h1>
      @if (canEdit()) {
        <button matButton="filled" [disabled]="!list.hasValue()" (click)="addRoute()">
          {{ t.addRoute }}
        </button>
      }
    </header>
    <section>
      <app-load [source]="list">
        <app-data-table [rows]="routes()">
          <ng-template appColumn="route" [title]="t.route" [rows]="routes()" let-row>
            <strong>{{ routeText(row) }}</strong>
          </ng-template>
          <ng-template appColumn="distance" [title]="t.distance" [rows]="routes()" let-row>
            {{ row.distanceKm }}
          </ng-template>
          <ng-template appColumn="duration" [title]="t.road" [rows]="routes()" let-row>
            {{ durationText(row.durationMin) }}
          </ng-template>
          <ng-template appColumn="line" [title]="t.line" [rows]="routes()" let-row>
            {{ row.polyline ? t.lineSet : t.lineMissing }}
          </ng-template>
          <ng-template appColumn="state" [title]="t.state" [rows]="routes()" let-row>
            <span class="tag" [class.approved]="stateOf(row) === 'on'">{{
              t.states[stateOf(row)]
            }}</span>
          </ng-template>
          @if (canEdit()) {
            <ng-template appColumn="actions" [rows]="routes()" let-row>
              <div class="actions">
                <button matButton (click)="edit(row)">{{ t.edit }}</button>
                @if (row.isActive) {
                  <button matButton (click)="turnOff(row)">{{ t.off }}</button>
                } @else {
                  <button matButton [disabled]="action.busy()" (click)="turnOn(row)">
                    {{ t.on }}
                  </button>
                }
              </div>
            </ng-template>
          }
        </app-data-table>
      </app-load>
    </section>

    @if (list.hasValue()) {
      <header>
        <h2>{{ t.cities }}</h2>
        @if (canEdit()) {
          <button matButton="outlined" (click)="addCity()">{{ t.addCity }}</button>
        }
      </header>
      <section>
        <app-data-table [rows]="cities()">
          <ng-template appColumn="ru" [title]="t.nameRu" [rows]="cities()" let-row>
            <strong>{{ row.name.ru }}</strong>
          </ng-template>
          <ng-template appColumn="tg" [title]="t.nameTg" [rows]="cities()" let-row>
            {{ row.name.tg }}
          </ng-template>
          <ng-template appColumn="state" [title]="t.state" [rows]="cities()" let-row>
            <span class="tag" [class.approved]="row.isActive">{{
              row.isActive ? t.states.on : t.states.off
            }}</span>
          </ng-template>
          @if (canEdit()) {
            <ng-template appColumn="actions" [rows]="cities()" let-row>
              <div class="actions">
                <button matButton (click)="renameCity(row)">{{ t.edit }}</button>
                @if (row.isActive) {
                  <button matButton (click)="turnOffCity(row)">{{ t.off }}</button>
                } @else {
                  <button matButton [disabled]="action.busy()" (click)="turnOnCity(row)">
                    {{ t.on }}
                  </button>
                }
              </div>
            </ng-template>
          }
        </app-data-table>
      </section>
    }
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
    h2 {
      margin: 0;
      font-size: 19px;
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
  `,
})
export class RoutesPage {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);

  protected readonly t = adminTexts.catalog;
  protected readonly routeText = routeText;
  protected readonly durationText = durationText;
  protected readonly canEdit = inject(Session).isAdmin;
  protected readonly action = new Action();
  protected readonly list = resource({
    loader: async () => {
      const [routes, cities] = await Promise.all([
        this.api.call('GET', '/routes', { result: adminRoutesSchema }),
        this.api.call('GET', '/cities', { result: adminCitiesSchema }),
      ]);
      return { routes, cities };
    },
  });
  protected readonly routes = computed(() =>
    this.list.hasValue() ? this.list.value().routes : [],
  );
  protected readonly cities = computed(() =>
    this.list.hasValue() ? this.list.value().cities : [],
  );
  private readonly closedCities = computed(
    () => new Set(this.cities().flatMap(({ id, isActive }) => (isActive ? [] : [id]))),
  );

  /** MEET-4: включённый маршрут выключенного города людям тоже не виден. */
  protected stateOf({ isActive, from, to }: AdminRoute): 'on' | 'off' | 'cityOff' {
    if (!isActive) return 'off';
    const closed = this.closedCities();
    return closed.has(from.cityId) || closed.has(to.cityId) ? 'cityOff' : 'on';
  }

  protected async addRoute(): Promise<void> {
    if (await editRoute(this.dialog, { part: 'new', cities: this.cities() })) this.list.reload();
  }

  protected async edit(route: AdminRoute): Promise<void> {
    if (await editRoute(this.dialog, { part: 'road', route })) this.list.reload();
  }

  protected async turnOff(route: AdminRoute): Promise<void> {
    const done = await askReason(this.dialog, {
      title: format(this.t.offTitle, { name: routeText(route) }),
      text: this.t.offRouteText,
      action: this.t.off,
      run: (reason) => this.update(route, { isActive: false, reason }),
    });
    if (done) this.list.reload();
  }

  protected turnOn(route: AdminRoute): Promise<void> {
    return this.action.run(async () => {
      await this.update(route, { isActive: true });
      this.list.reload();
    });
  }

  protected async addCity(): Promise<void> {
    const repeat = new RepeatKey();
    const isSaved = await askName(this.dialog, {
      title: this.t.addCity,
      run: (name) =>
        repeat.run({ name }, (key) =>
          this.api.call('POST', '/cities', { body: { name }, key, result: adminCitySchema }),
        ),
    });
    if (isSaved) this.list.reload();
  }

  protected async renameCity(city: AdminCity): Promise<void> {
    const isSaved = await askName(this.dialog, {
      title: city.name.ru,
      name: city.name,
      run: (name) => this.updateCity(city, { name }),
    });
    if (isSaved) this.list.reload();
  }

  protected async turnOffCity(city: AdminCity): Promise<void> {
    const done = await askReason(this.dialog, {
      title: format(this.t.offTitle, { name: city.name.ru }),
      text: this.t.offCityText,
      action: this.t.off,
      run: (reason) => this.updateCity(city, { isActive: false, reason }),
    });
    if (done) this.list.reload();
  }

  protected turnOnCity(city: AdminCity): Promise<void> {
    return this.action.run(async () => {
      await this.updateCity(city, { isActive: true });
      this.list.reload();
    });
  }

  private update({ id }: AdminRoute, body: UpdateRoute): Promise<AdminRoute> {
    return this.api.call('PATCH', `/routes/${id}`, { body, result: adminRouteSchema });
  }

  private updateCity({ id }: AdminCity, body: UpdateCity): Promise<AdminCity> {
    return this.api.call('PATCH', `/cities/${id}`, { body, result: adminCitySchema });
  }
}
