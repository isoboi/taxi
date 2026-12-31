import { ChangeDetectionStrategy, Component, computed, inject, resource } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatTabsModule } from '@angular/material/tabs';
import { RouterLink } from '@angular/router';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import {
  attentionTakenSchema,
  caseStatusSchema,
  type ComplaintEntry,
  complaintEntrySchema,
  complaintPageSchema,
  type SosEntry,
  sosEntrySchema,
  sosPageSchema,
} from '@taxi/shared';
import { z } from 'zod';
import { Action } from '../core/action';
import { Api } from '../core/api';
import { Session } from '../core/session';
import { urlFilters } from '../core/url-filters';
import { caseDetails, type Contact, contacts } from '../summary/case-texts';
import { Column, DataTable } from '../ui/data-table';
import { Load } from '../ui/load';
import { momentText } from '../ui/moment';
import { refreshLive } from '../ui/refresh';
import { resolveCase, showOnMap } from './case-actions';

const TABS = ['sos', 'complaints'] as const;
const filtersSchema = z.object({
  tab: z.enum(TABS).optional().catch(undefined),
  status: caseStatusSchema.optional().catch(undefined),
  cursor: z.uuid().optional().catch(undefined),
});
type Entry = SosEntry | ComplaintEntry;
const isSos = (one: Entry): one is SosEntry => 'position' in one;

/** «Споры и SOS»: SAFE-7, REV-6. */
@Component({
  imports: [
    Column,
    DataTable,
    Load,
    MatButton,
    MatFormFieldModule,
    MatSelectModule,
    MatTabsModule,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>{{ t.title }}</h1>
    <nav mat-tab-nav-bar [tabPanel]="panel" mat-stretch-tabs="false">
      @for (one of tabs; track one) {
        <button mat-tab-link type="button" [active]="tab() === one" (click)="open(one)">
          {{ t.tabs[one] }}
        </button>
      }
    </nav>
    <mat-tab-nav-panel #panel>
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
      @if (action.error(); as text) {
        <p class="error" role="alert">{{ text }}</p>
      }
      <section>
        <app-load [source]="list">
          <app-data-table
            [rows]="rows()"
            [cursor]="filters.value().cursor"
            [nextCursor]="nextCursor()"
            (page)="filters.set({ cursor: $event })"
          >
            <ng-template appColumn="time" [title]="t.time" [rows]="rows()" let-one>
              <strong>{{ moment(one.createdAt) }}</strong>
              <div>
                <span class="tag" [class]="tagOf[one.status]">{{ t.statuses[one.status] }}</span>
              </div>
            </ng-template>
            <ng-template appColumn="case" [title]="t.what" [rows]="rows()" let-one>
              <div>{{ tripText(one) }}</div>
              @if (one.tripId; as trip) {
                <a routerLink="/trips" [queryParams]="{ trip }">{{ tripLink }}</a>
              }
              @for (line of details(one); track $index) {
                <div class="text">{{ line }}</div>
              }
              @if (one.resolution; as text) {
                <div class="text muted">{{ t.resolution }}: {{ text }}</div>
              }
            </ng-template>
            <ng-template appColumn="people" [title]="t.people" [rows]="rows()" let-one>
              @for (person of people(one); track $index) {
                <div>
                  {{ person.name }}
                  @if (person.phone; as phone) {
                    <a [href]="'tel:' + phone">{{ phone }}</a>
                  }
                  <div class="muted">{{ person.note }}</div>
                </div>
              }
            </ng-template>
            <ng-template appColumn="owner" [title]="t.owner" [rows]="rows()" let-one>
              {{ one.assignee?.name ?? t.nobody }}
            </ng-template>
            <ng-template appColumn="actions" [rows]="rows()" let-one>
              @if (hasPlace(one)) {
                <button matButton (click)="map(one)">{{ t.map }}</button>
              }
              @if (session.canHelp() && one.status !== 'resolved') {
                @if (one.status === 'open') {
                  <button matButton="outlined" [disabled]="action.busy()" (click)="take(one)">
                    {{ t.take }}
                  </button>
                } @else if (canRelease(one)) {
                  <button matButton [disabled]="action.busy()" (click)="release(one)">
                    {{ t.release }}
                  </button>
                }
                <button matButton="outlined" [disabled]="action.busy()" (click)="resolve(one)">
                  {{ t.resolve }}
                </button>
              }
            </ng-template>
          </app-data-table>
        </app-load>
      </section>
    </mat-tab-nav-panel>
  `,
  styles: `
    :host,
    mat-tab-nav-panel {
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    mat-form-field {
      width: 240px;
    }
    section {
      overflow: hidden;
      border-radius: 22px;
      background: var(--card);
    }
    .text {
      max-width: 420px;
      overflow-wrap: anywhere;
      white-space: pre-line;
    }
  `,
})
export class CasesPage {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);
  protected readonly session = inject(Session);

  protected readonly t = adminTexts.cases;
  protected readonly tripLink = adminTexts.trips.trip;
  protected readonly tabs = TABS;
  protected readonly statuses = caseStatusSchema.options;
  protected readonly tagOf = { open: 'rejected', in_work: 'pending', resolved: 'approved' };
  protected readonly moment = momentText;
  protected readonly action = new Action();
  protected readonly filters = urlFilters(filtersSchema);
  protected readonly tab = computed(() => this.filters.value().tab ?? 'sos');

  protected readonly list = resource({
    params: () => {
      const { status, cursor } = this.filters.value();
      return { tab: this.tab(), query: { status, cursor } };
    },
    loader: async ({
      params: { tab, query },
    }): Promise<{ items: Entry[]; nextCursor: string | null }> =>
      tab === 'sos'
        ? this.api.call('GET', '/sos', { query, result: sosPageSchema })
        : this.api.call('GET', '/complaints', { query, result: complaintPageSchema }),
  });
  protected readonly rows = computed(() => (this.list.hasValue() ? this.list.value().items : []));
  protected readonly nextCursor = computed(() =>
    this.list.hasValue() ? this.list.value().nextCursor : null,
  );

  constructor() {
    refreshLive(() => {
      if (!this.action.busy()) this.list.reload();
    });
  }

  protected open(tab: (typeof TABS)[number]): void {
    this.action.error.set(null);
    this.filters.set({ tab: tab === 'sos' ? undefined : tab, status: undefined });
  }

  protected tripText({ from, to, departsAt }: Entry): string {
    if (!from || !to) return adminTexts.summary.sosNoTrip;
    const route = `${from.city.ru} → ${to.city.ru}`;
    return departsAt ? format(this.t.trip, { route, time: momentText(departsAt) }) : route;
  }

  protected details(one: Entry): string[] {
    if (isSos(one)) return caseDetails(one);
    const { plate, text } = one;
    return [text, ...(plate ? [format(adminTexts.summary.sosPlate, { plate })] : [])];
  }

  protected people(one: Entry): Contact[] {
    if (isSos(one)) return contacts(one);
    const { person, driver } = one;
    const note = person.isDriver ? this.t.byDriver : this.t.byRider;
    const author = { name: person.name, phone: person.phone, note };
    return driver && !person.isDriver
      ? [author, { ...driver, note: adminTexts.summary.driver }]
      : [author];
  }

  protected hasPlace = (one: Entry): one is SosEntry => isSos(one) && one.position !== null;
  protected map = (one: SosEntry): void => showOnMap(this.dialog, one);

  protected canRelease({ assignee }: Entry): boolean {
    return assignee?.id === this.session.staff()?.id || this.session.isAdmin();
  }

  protected take(one: Entry): Promise<void> {
    return this.change(() =>
      isSos(one)
        ? this.api.call('POST', `/attention/sos/${one.id}/take`, { result: attentionTakenSchema })
        : this.move(one, 'in_work'),
    );
  }

  protected release(one: Entry): Promise<void> {
    return this.change(() =>
      isSos(one)
        ? this.api.call('DELETE', `/attention/sos/${one.id}/take`, { result: z.null() })
        : this.move(one, 'open'),
    );
  }

  protected async resolve(one: Entry): Promise<void> {
    this.action.error.set(null);
    const done = await resolveCase(
      this.dialog,
      this.api,
      isSos(one)
        ? { path: `/sos/${one.id}`, result: sosEntrySchema }
        : {
            path: `/complaints/${one.id}`,
            body: { status: 'resolved' },
            result: complaintEntrySchema,
          },
    );
    if (done) this.list.reload();
  }

  private move({ id }: ComplaintEntry, status: 'open' | 'in_work') {
    const result = complaintEntrySchema;
    return this.api.call('PATCH', `/complaints/${id}`, { body: { status }, result });
  }

  /** Список обновляем и после отказа: случай мог взять другой. */
  private change(work: () => Promise<unknown>): Promise<void> {
    return this.action.run(async () => {
      try {
        await work();
      } finally {
        this.list.reload();
      }
    });
  }
}
