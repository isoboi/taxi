import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  resource,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { RouterLink } from '@angular/router';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import {
  answeredSchema,
  attentionSchema,
  attentionTakenSchema,
  sosEntrySchema,
  type StaffAnswer,
  summarySchema,
} from '@taxi/shared';
import { z } from 'zod';
import { resolveCase, showOnMap, type SosCase } from '../cases/case-actions';
import { Action } from '../core/action';
import { Api } from '../core/api';
import { Session } from '../core/session';
import { dayText } from '../drivers/driver-texts';
import { Column, DataTable } from '../ui/data-table';
import { Load } from '../ui/load';
import { refreshLive } from '../ui/refresh';
import { type Case, caseDetails, caseRoute, caseTime, caseTitle, contacts } from './case-texts';

/** Первая страница: числа на сегодня и завтра и то, что требует внимания (ATT-1…ATT-3). */
@Component({
  imports: [Column, DataTable, Load, MatButton, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>{{ t.title }}</h1>
    <app-load [source]="summary">
      <div class="days">
        @for (day of days(); track day.date) {
          <section class="day">
            <h2>{{ $first ? t.today : t.tomorrow }}, {{ dayText(day.date) }}</h2>
            <dl>
              @for (key of numbers; track key) {
                <div>
                  <dt>{{ t.numbers[key] }}</dt>
                  <dd>{{ day[key] }}</dd>
                </div>
              }
            </dl>
          </section>
        }
      </div>
    </app-load>

    <h2>{{ t.attention }}</h2>
    @if (notice(); as text) {
      <p class="notice" role="status">{{ text }}</p>
    }
    @if (action.error(); as text) {
      <p class="error" role="alert">{{ text }}</p>
    }
    <section>
      <app-load [source]="list">
        @if (cases().length === 0) {
          <p class="calm muted">{{ t.calm }}</p>
        } @else {
          <app-data-table [rows]="cases()">
            <ng-template appColumn="time" [title]="t.time" [rows]="cases()" let-one>
              <strong>{{ caseTime(one) }}</strong>
              <div class="muted">{{ caseRoute(one) }}</div>
              @if (one.tripId; as trip) {
                <a routerLink="/trips" [queryParams]="{ trip }">{{ common.trips.trip }}</a>
              }
            </ng-template>
            <ng-template appColumn="case" [title]="t.what" [rows]="cases()" let-one>
              <strong>{{ caseTitle(one) }}</strong>
              <div class="muted">{{ t.todo[one.type] }}</div>
              @for (detail of caseDetails(one); track $index) {
                <div>{{ detail }}</div>
              }
            </ng-template>
            <ng-template appColumn="people" [title]="t.call" [rows]="cases()" let-one>
              @for (person of contacts(one); track $index) {
                <div>
                  {{ person.name }}
                  @if (person.phone; as phone) {
                    <a [href]="'tel:' + phone">{{ phone }}</a>
                  }
                  <div class="muted">{{ person.note }}</div>
                </div>
              }
            </ng-template>
            <ng-template appColumn="owner" [title]="t.owner" [rows]="cases()" let-one>
              <div>{{ one.assignee?.name ?? t.nobody }}</div>
              @if (canAct()) {
                @if (!one.assignee) {
                  <button matButton="outlined" [disabled]="action.busy()" (click)="take(one)">
                    {{ t.take }}
                  </button>
                } @else if (canRelease(one)) {
                  <button matButton [disabled]="action.busy()" (click)="release(one)">
                    {{ t.release }}
                  </button>
                }
              }
            </ng-template>
            <ng-template appColumn="answer" [rows]="cases()" let-one>
              @if (one.type === 'sos') {
                @if (one.position) {
                  <button matButton (click)="map(one)">{{ common.cases.map }}</button>
                }
                @if (canAct()) {
                  <button matButton="outlined" [disabled]="action.busy()" (click)="resolve(one)">
                    {{ common.cases.resolve }}
                  </button>
                }
              }
              @if (canAct() && one.type === 'passenger_silent') {
                @if (leaving() === one.id) {
                  <p>{{ leaveText(one.riderName) }}</p>
                  <button
                    matButton="filled"
                    class="danger"
                    [disabled]="action.busy()"
                    (click)="answer(one, 'no')"
                  >
                    {{ t.leave }}
                  </button>
                  <button matButton [disabled]="action.busy()" (click)="leaving.set(null)">
                    {{ common.cancel }}
                  </button>
                } @else {
                  <button
                    matButton="outlined"
                    [disabled]="action.busy()"
                    (click)="answer(one, 'yes')"
                  >
                    {{ t.yes }}
                  </button>
                  <button matButton [disabled]="action.busy()" (click)="answer(one, 'keep')">
                    {{ t.keep }}
                  </button>
                  <!-- последней: на её месте не должна появиться «Освободить место» -->
                  <button matButton [disabled]="action.busy()" (click)="leaving.set(one.id)">
                    {{ t.no }}
                  </button>
                }
              }
              @if (canAct() && one.type === 'passenger_waiting') {
                <button
                  matButton="outlined"
                  [disabled]="action.busy()"
                  (click)="answer(one, 'excused')"
                >
                  {{ t.excused }}
                </button>
                <button matButton [disabled]="action.busy()" (click)="answer(one, 'no')">
                  {{ t.missed }}
                </button>
              }
            </ng-template>
          </app-data-table>
        }
      </app-load>
    </section>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    .days {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 24px;
    }
    section {
      overflow: hidden;
      border-radius: 22px;
      background: var(--card);
    }
    .day {
      padding: 24px;
    }
    h2,
    p {
      margin: 0;
    }
    h2 {
      font-size: 19px;
    }
    dl {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 16px;
      margin: 16px 0 0;
    }
    dl div {
      display: flex;
      flex-direction: column-reverse;
      justify-content: flex-end;
      gap: 4px;
    }
    dt {
      color: var(--muted);
      font-size: 14px;
    }
    dd {
      margin: 0;
      font-size: 28px;
      font-weight: 600;
    }
    .calm {
      padding: 32px;
    }
    .notice {
      padding: 12px 16px;
      border-radius: 14px;
      background: var(--waitBg);
      color: var(--waitText);
    }
  `,
})
export class SummaryPage {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);
  private readonly session = inject(Session);

  protected readonly t = adminTexts.summary;
  protected readonly common = adminTexts;
  protected readonly numbers = ['trips', 'alone', 'groups', 'freeDrivers'] as const;
  protected readonly dayText = dayText;
  protected readonly caseDetails = caseDetails;
  protected readonly caseRoute = caseRoute;
  protected readonly caseTime = caseTime;
  protected readonly caseTitle = caseTitle;
  protected readonly contacts = contacts;

  protected readonly summary = resource({
    loader: () => this.api.call('GET', '/summary', { result: summarySchema }),
  });
  protected readonly days = computed(() =>
    this.summary.hasValue() ? this.summary.value().days : [],
  );
  protected readonly list = resource({
    loader: () => this.api.call('GET', '/attention', { result: attentionSchema }),
  });
  protected readonly cases = computed(() => (this.list.hasValue() ? this.list.value().items : []));

  protected readonly canAct = this.session.canHelp;
  protected readonly action = new Action();
  protected readonly notice = signal<string | null>(null);
  /** У кого спрашиваем «Освободить место?»: одно случайное нажатие не должно снять человека. */
  protected readonly leaving = signal<string | null>(null);

  constructor() {
    refreshLive(() => {
      if (!this.action.busy()) this.reload();
    });
  }

  protected leaveText = (name: string) => format(this.t.leaveSure, { name });

  protected canRelease({ assignee }: Case): boolean {
    return assignee?.id === this.session.staff()?.id || this.session.isAdmin();
  }

  protected take(one: Case): Promise<void> {
    return this.change(async () => {
      const result = attentionTakenSchema;
      const { assignee } = await this.api.call('POST', this.path(one), { result });
      if (assignee && assignee.id !== this.session.staff()?.id)
        this.notice.set(format(this.t.takenBy, { name: assignee.name }));
    });
  }

  protected release(one: Case): Promise<void> {
    return this.change(() => this.api.call('DELETE', this.path(one), { result: z.null() }));
  }

  protected map = (one: SosCase): void => showOnMap(this.dialog, one);

  protected async resolve({ id }: SosCase): Promise<void> {
    this.action.error.set(null);
    const request = { path: `/sos/${id}`, result: sosEntrySchema };
    if (await resolveCase(this.dialog, this.api, request)) this.reload();
  }

  /** CONF-7, BOARD-4. Человек мог успеть ответить сам: тогда действует его ответ. */
  protected answer(
    one: Case & { type: 'passenger_silent' | 'passenger_waiting' },
    answer: StaffAnswer['answer'],
  ) {
    return this.change(async () => {
      const done = await this.api.call('POST', `/questions/${one.questionId}/answer`, {
        body: { answer },
        result: answeredSchema,
      });
      this.leaving.set(null);
      if (done.answer !== answer) this.notice.set(format(this.t.answered, { name: one.riderName }));
    });
  }

  /** Список обновляем и после отказа: случая могло уже не быть. */
  private change(work: () => Promise<unknown>): Promise<void> {
    this.notice.set(null);
    return this.action.run(async () => {
      try {
        await work();
      } finally {
        this.reload();
      }
    });
  }

  private reload(): void {
    this.list.reload();
    this.summary.reload();
  }

  private path = ({ type, id }: Case) => `/attention/${type}/${id}/take`;
}
