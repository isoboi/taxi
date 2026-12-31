import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  resource,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { adminTexts } from '@taxi/i18n/admin';
import { adminDriversPageSchema, verificationStatusSchema } from '@taxi/shared';
import { z } from 'zod';
import { Api } from '../core/api';
import { Session } from '../core/session';
import { urlFilters } from '../core/url-filters';
import { Load } from '../ui/load';
import { DriverCard } from './driver-card';
import { carText } from './driver-texts';

const REFRESH_MS = 30_000;
/** Запрос уходит, когда перестали печатать. */
const TYPING_MS = 300;

const statusSchema = z.enum(['waiting', 'low_rating', 'all', ...verificationStatusSchema.options]);
const filtersSchema = z.object({
  status: statusSchema.optional().catch(undefined),
  search: z.string().max(50).optional().catch(undefined),
  cursor: z.uuid().optional().catch(undefined),
  driver: z.uuid().optional().catch(undefined),
});

@Component({
  imports: [DriverCard, Load, MatButton, MatFormFieldModule, MatInput, MatSelectModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <aside>
      <h1>{{ t.title }}</h1>
      <mat-form-field subscriptSizing="dynamic">
        <mat-label>{{ t.search }}</mat-label>
        <input
          #search
          matInput
          type="search"
          maxlength="50"
          [value]="filters.value().search ?? ''"
          (input)="type(search.value)"
        />
      </mat-form-field>
      <mat-form-field subscriptSizing="dynamic">
        <mat-label>{{ t.status }}</mat-label>
        <mat-select [value]="status()" (valueChange)="filters.set({ status: $event })">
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
                [class.chosen]="one.id === filters.value().driver"
                [attr.aria-current]="one.id === filters.value().driver"
                (click)="choose(one.id)"
              >
                <strong>{{ one.name }}</strong>
                <span>{{ car(one) ?? t.noCar }}</span>
                <span class="tag" [class]="one.isWaiting ? 'pending' : one.status">{{
                  one.isWaiting && one.status === 'approved' ? t.newPhoto : t.state[one.status]
                }}</span>
              </button>
            </li>
          } @empty {
            <li class="muted">
              {{ status() === 'waiting' && !filters.value().search ? t.emptyQueue : empty }}
            </li>
          }
        </ul>
        @if (filters.value().cursor || page()?.nextCursor) {
          <nav>
            <button
              matButton
              [disabled]="!filters.value().cursor"
              (click)="filters.set({ cursor: undefined })"
            >
              {{ table.first }}
            </button>
            <button matButton [disabled]="!page()?.nextCursor" (click)="next()">
              {{ table.next }}
            </button>
          </nav>
        }
      </app-load>
    </aside>
    <section>
      <!-- другой водитель: новая карточка, без снимков и галочек прежнего -->
      @for (id of chosen(); track id) {
        <app-driver-card [id]="id" (changed)="list.reload()" />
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
export class DriversPage {
  private readonly api = inject(Api);
  private readonly session = inject(Session);
  private typing: ReturnType<typeof setTimeout> | undefined;

  protected readonly t = adminTexts.drivers;
  protected readonly table = adminTexts.table;
  protected readonly empty = adminTexts.table.empty;
  protected readonly statuses = statusSchema.options;
  protected readonly car = carText;
  protected readonly filters = urlFilters(filtersSchema);
  /** Диспетчер на анкеты не отвечает: очередь ему не нужна, он ищет по имени и телефону. */
  protected readonly status = computed(
    () =>
      this.filters.value().status ??
      (this.session.staff()?.role === 'dispatcher' ? 'all' : 'waiting'),
  );
  protected readonly chosen = computed(() => {
    const { driver } = this.filters.value();
    return driver ? [driver] : [];
  });
  protected readonly list = resource({
    params: () => {
      const { search, cursor } = this.filters.value();
      const status = this.status();
      return { search, cursor, status: status === 'all' ? undefined : status };
    },
    // выбрали другого водителя: сам список от этого не меняется
    loader: ({ params }) =>
      this.api.call('GET', '/drivers', { query: params, result: adminDriversPageSchema }),
  });
  protected readonly page = computed(() => (this.list.hasValue() ? this.list.value() : undefined));

  constructor() {
    const timer = setInterval(() => {
      if (!document.hidden) this.list.reload();
    }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      clearTimeout(this.typing);
    });
  }

  protected type(search: string): void {
    clearTimeout(this.typing);
    this.typing = setTimeout(() => this.filters.set({ search }), TYPING_MS);
  }

  protected choose(driver: string): void {
    // cursor указан явно: остаёмся на той же странице очереди, а «Назад» вернёт прежнего водителя
    this.filters.set({ driver, cursor: this.filters.value().cursor });
  }

  protected next(): void {
    this.filters.set({ cursor: this.page()?.nextCursor ?? undefined });
  }
}
