import { ChangeDetectionStrategy, Component, computed, inject, resource } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import {
  adminCitiesSchema,
  type AdminCity,
  type AdminPlace,
  adminPlaceSchema,
  adminPlacesSchema,
} from '@taxi/shared';
import { z } from 'zod';
import { Api } from '../core/api';
import { Session } from '../core/session';
import { urlFilters } from '../core/url-filters';
import { Column, DataTable } from '../ui/data-table';
import { Load } from '../ui/load';
import { momentText } from '../ui/moment';
import { PointMap } from '../ui/point-map';
import { askName } from './name-dialog';
import { addPlace } from './place-dialog';

const filtersSchema = z.object({ city: z.uuid().optional().catch(undefined) });

/** MEET-1: у города одно действующее место, прежние остались собранным группам. */
@Component({
  imports: [Column, DataTable, Load, MatButton, PointMap],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>{{ t.places }}</h1>
    <app-load [source]="list">
      <div class="columns">
        <ul>
          @for (one of cities(); track one.id) {
            <li>
              <button
                type="button"
                [class.chosen]="one.id === city()?.id"
                [attr.aria-current]="one.id === city()?.id"
                (click)="filters.set({ city: one.id })"
              >
                <strong>{{ one.name.ru }}</strong>
                <span class="muted">{{ currentOf(one)?.name?.ru ?? t.noPlaceShort }}</span>
              </button>
            </li>
          }
        </ul>
        @if (city(); as city) {
          <div class="city">
            <section class="card">
              <header>
                <h2>{{ city.name.ru }}</h2>
                @if (canEdit()) {
                  <button matButton="filled" (click)="add(city)">{{ t.newPlace }}</button>
                }
              </header>
              @if (currentOf(city); as place) {
                <div class="place">
                  <div>
                    <strong>{{ place.name.ru }}</strong>
                    <div>{{ place.name.tg }}</div>
                    <div class="muted">
                      {{ arriveText(place) }} · {{ pointText(place) }} ·
                      {{ sinceText(place) }}
                    </div>
                  </div>
                  @if (canEdit()) {
                    <button matButton (click)="rename(place)">{{ t.rename }}</button>
                  }
                </div>
                <app-point-map [point]="place" />
              } @else {
                <p class="muted">{{ t.noPlace }}</p>
              }
            </section>
            @if (earlier().length) {
              <h2>{{ t.earlier }}</h2>
              <section>
                <app-data-table [rows]="earlier()">
                  <ng-template appColumn="name" [title]="t.name" [rows]="earlier()" let-row>
                    <strong>{{ row.name.ru }}</strong>
                  </ng-template>
                  <ng-template appColumn="point" [title]="t.point" [rows]="earlier()" let-row>
                    {{ pointText(row) }}
                  </ng-template>
                  <ng-template appColumn="from" [title]="t.activeFrom" [rows]="earlier()" let-row>
                    {{ momentText(row.activeFrom) }}
                  </ng-template>
                  <ng-template appColumn="to" [title]="t.activeTo" [rows]="earlier()" let-row>
                    {{ row.activeTo ? momentText(row.activeTo) : '' }}
                  </ng-template>
                </app-data-table>
              </section>
            }
          </div>
        }
      </div>
    </app-load>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    .columns {
      display: grid;
      grid-template-columns: 280px 1fr;
      gap: 24px;
      align-items: start;
    }
    ul {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li button {
      display: flex;
      flex-direction: column;
      gap: 4px;
      width: 100%;
      padding: 12px 16px;
      border: 2px solid transparent;
      border-radius: 14px;
      background: var(--card);
      color: var(--text);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    li button:hover {
      border-color: var(--line);
    }
    li button.chosen {
      border-color: var(--selected);
    }
    .city {
      display: flex;
      flex-direction: column;
      gap: 16px;
      min-width: 0;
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
    .card {
      display: flex;
      flex-direction: column;
      gap: 16px;
      padding: 24px;
    }
    header,
    .place {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    p {
      margin: 0;
    }
  `,
})
export class PlacesPage {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);

  protected readonly t = adminTexts.catalog;
  protected readonly momentText = momentText;
  protected readonly canEdit = inject(Session).isAdmin;
  protected readonly filters = urlFilters(filtersSchema);
  protected readonly list = resource({
    loader: async () => {
      const [cities, places] = await Promise.all([
        this.api.call('GET', '/cities', { result: adminCitiesSchema }),
        this.api.call('GET', '/meeting-places', { result: adminPlacesSchema }),
      ]);
      return { cities, places };
    },
  });
  protected readonly cities = computed(() =>
    this.list.hasValue() ? this.list.value().cities : [],
  );
  private readonly places = computed(() => (this.list.hasValue() ? this.list.value().places : []));
  protected readonly city = computed(() => {
    const all = this.cities();
    return all.find(({ id }) => id === this.filters.value().city) ?? all[0];
  });
  protected readonly earlier = computed(() =>
    this.places().filter(({ cityId, isCurrent }) => cityId === this.city()?.id && !isCurrent),
  );

  protected currentOf({ id }: AdminCity): AdminPlace | undefined {
    return this.places().find(({ cityId, isCurrent }) => cityId === id && isCurrent);
  }

  protected arriveText({ arriveBeforeMin }: AdminPlace): string {
    return format(this.t.arriveValue, { min: arriveBeforeMin });
  }

  protected pointText({ lat, lng }: AdminPlace): string {
    return `${lat}, ${lng}`;
  }

  protected sinceText({ activeFrom }: AdminPlace): string {
    return format(this.t.since, { date: momentText(activeFrom) });
  }

  protected async add(city: AdminCity): Promise<void> {
    if (!(await addPlace(this.dialog, { city, current: this.currentOf(city) }))) return;
    // MEET-2
    this.snack.open(this.t.placeSaved, adminTexts.close, { duration: 8000 });
    this.list.reload();
  }

  /** MEET-3: точку и время прихода не правим, для этого есть новое место. */
  protected async rename(place: AdminPlace): Promise<void> {
    const isSaved = await askName(this.dialog, {
      title: this.t.rename,
      name: place.name,
      run: (name) =>
        this.api.call('PATCH', `/meeting-places/${place.id}`, {
          body: { name },
          result: adminPlaceSchema,
        }),
    });
    if (isSaved) this.list.reload();
  }
}
