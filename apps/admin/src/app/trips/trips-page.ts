import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  resource,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { adminRoutesSchema, adminTripsPageSchema, tripStatusSchema } from '@taxi/shared';
import { z } from 'zod';
import { routeText } from '../catalog/catalog-texts';
import { Api } from '../core/api';
import { urlFilters } from '../core/url-filters';
import { Load } from '../ui/load';
import { refreshLive } from '../ui/refresh';
import { TripCard } from './trip-card';
import { TRIP_TAGS, tripRoute, tripTime } from './trip-texts';

const TYPING_MS = 300;

// телефона в адресе быть не должно: поиск живёт только на странице
const filtersSchema = z.object({
  date: z.iso.date().optional().catch(undefined),
  route: z.uuid().optional().catch(undefined),
  status: tripStatusSchema.optional().catch(undefined),
  cursor: z.uuid().optional().catch(undefined),
  trip: z.uuid().optional().catch(undefined),
});

/** «Поездки и заявки»: список слева, карточка справа. */
@Component({
  imports: [Load, MatButton, MatFormFieldModule, MatInput, MatSelectModule, TripCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <aside>
      <h1>{{ t.title }}</h1>
      <mat-form-field subscriptSizing="dynamic">
        <mat-label>{{ t.search }}</mat-label>
        <input
          #field
          matInput
          type="search"
          name="search"
          maxlength="50"
          autocomplete="off"
          (input)="type(field.value)"
        />
      </mat-form-field>
      <mat-form-field subscriptSizing="dynamic">
        <mat-label>{{ t.date }}</mat-label>
        <input
          #date
          matInput
          type="date"
          name="date"
          [value]="filters.value().date ?? ''"
          (change)="filters.set({ date: date.value })"
        />
      </mat-form-field>
      <mat-form-field subscriptSizing="dynamic">
        <mat-label>{{ t.route }}</mat-label>
        <mat-select
          [value]="filters.value().route ?? ''"
          (valueChange)="filters.set({ route: $event })"
        >
          <mat-option value="">{{ t.all }}</mat-option>
          @for (one of routes(); track one.id) {
            <mat-option [value]="one.id">{{ routeText(one) }}</mat-option>
          }
        </mat-select>
      </mat-form-field>
      <mat-form-field subscriptSizing="dynamic">
        <mat-label>{{ t.status }}</mat-label>
        <mat-select
          [value]="filters.value().status ?? ''"
          (valueChange)="filters.set({ status: $event || undefined })"
        >
          <mat-option value="">{{ t.all }}</mat-option>
          @for (one of statuses; track one) {
            <mat-option [value]="one">{{ t.statuses[one] }}</mat-option>
          }
        </mat-select>
      </mat-form-field>
      <app-load [source]="list">
        <ul>
          @for (one of page()?.items; track one.id) {
            <li>
              <button
                type="button"
                [class.chosen]="one.id === filters.value().trip"
                [attr.aria-current]="one.id === filters.value().trip"
                (click)="choose(one.id)"
              >
                <strong>{{ time(one) }}</strong>
                <span>{{ route(one) }}</span>
                <span>{{ one.driver?.name ?? t.noDriver }}{{ one.plate && ', ' + one.plate }}</span>
                <span>{{ people(one.people) }}</span>
                <span class="tag" [class]="tags[one.status]">{{ t.statuses[one.status] }}</span>
              </button>
            </li>
          } @empty {
            <li class="muted">{{ table.empty }}</li>
          }
        </ul>
        @if (filters.value().cursor || page()?.nextCursor) {
          <nav>
            <button matButton [disabled]="!filters.value().cursor" (click)="turn(undefined)">
              {{ table.first }}
            </button>
            <button
              matButton
              [disabled]="!page()?.nextCursor"
              (click)="turn(page()?.nextCursor ?? undefined)"
            >
              {{ table.next }}
            </button>
          </nav>
        }
      </app-load>
    </aside>
    <section>
      @for (id of chosen(); track id) {
        <app-trip-card [id]="id" (changed)="list.reload()" />
      } @empty {
        <p class="muted">{{ t.choose }}</p>
      }
    </section>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: 340px 1fr;
      gap: 24px;
      align-items: start;
    }
    aside {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    section {
      min-width: 0;
      border-radius: 22px;
      background: var(--card);
    }
    section > p {
      padding: 32px;
      margin: 0;
    }
    ul {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li.muted {
      padding: 16px;
    }
    li button {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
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
    nav {
      display: flex;
      justify-content: space-between;
    }
  `,
})
export class TripsPage {
  private readonly api = inject(Api);
  private typing: ReturnType<typeof setTimeout> | undefined;

  protected readonly t = adminTexts.trips;
  protected readonly table = adminTexts.table;
  protected readonly statuses = tripStatusSchema.options;
  protected readonly tags = TRIP_TAGS;
  protected readonly time = tripTime;
  protected readonly route = tripRoute;
  protected readonly routeText = routeText;
  protected readonly filters = urlFilters(filtersSchema);
  protected readonly search = signal('');
  protected readonly chosen = computed(() => {
    const { trip } = this.filters.value();
    return trip ? [trip] : [];
  });

  private readonly catalog = resource({
    loader: () => this.api.call('GET', '/routes', { result: adminRoutesSchema }),
  });
  protected readonly routes = computed(() => (this.catalog.hasValue() ? this.catalog.value() : []));
  private readonly query = computed(
    () => {
      const { date, route: routeId, status, cursor } = this.filters.value();
      return { search: this.search() || undefined, date, routeId, status, cursor };
    },
    // выбрали другую поездку: сам список от этого не меняется
    { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  protected readonly list = resource({
    params: () => this.query(),
    loader: ({ params }) =>
      this.api.call('POST', '/trips/search', { body: params, result: adminTripsPageSchema }),
  });
  protected readonly page = computed(() => (this.list.hasValue() ? this.list.value() : undefined));

  constructor() {
    refreshLive(() => this.list.reload());
    inject(DestroyRef).onDestroy(() => clearTimeout(this.typing));
  }

  protected people = (count: number) => format(this.t.people, { count });

  protected type(search: string): void {
    clearTimeout(this.typing);
    this.typing = setTimeout(() => {
      this.search.set(search.trim());
      // новый поиск начинает список сначала
      if (this.filters.value().cursor) this.filters.set({});
    }, TYPING_MS);
  }

  protected choose(trip: string): void {
    // cursor указан явно: остаёмся на той же странице списка, а «Назад» вернёт прежнюю поездку
    this.filters.set({ trip, cursor: this.filters.value().cursor });
  }

  protected turn(cursor: string | undefined): void {
    this.filters.set({ cursor });
  }
}
