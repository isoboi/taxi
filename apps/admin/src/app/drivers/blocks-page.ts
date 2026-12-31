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
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { type Blocks, blocksSchema } from '@taxi/shared';
import { z } from 'zod';
import { Api } from '../core/api';
import { Session } from '../core/session';
import { cancelReason } from '../summary/case-texts';
import { Column, DataTable } from '../ui/data-table';
import { Load } from '../ui/load';
import { momentText } from '../ui/moment';
import { askReason } from '../ui/reason-dialog';
import { refreshEvery } from '../ui/refresh';

type Driver = Blocks['items'][number];

/** Кто заблокирован и у кого осталась одна отмена: CANC-8, CANC-11. */
@Component({
  imports: [Column, DataTable, Load, MatButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>{{ t.title }}</h1>
    @if (lifted(); as name) {
      <p class="notice" role="status">{{ liftedText(name) }}</p>
    }
    <section>
      <app-load [source]="list">
        <app-data-table [rows]="rows()">
          <ng-template appColumn="driver" [title]="t.driver" [rows]="rows()" let-one>
            <strong>{{ one.name }}</strong>
            @if (one.phone; as phone) {
              <div>
                <a [href]="'tel:' + phone">{{ phone }}</a>
              </div>
            }
          </ng-template>
          <ng-template appColumn="state" [title]="t.state" [rows]="rows()" let-one>
            @if (one.block; as block) {
              <span class="tag rejected">{{ t.blocked }}</span>
              <div class="muted">{{ untilText(block.endsAt) }}</div>
            } @else {
              <span class="tag pending">{{ t.oneLeft }}</span>
            }
          </ng-template>
          <ng-template appColumn="history" [title]="t.history" [rows]="rows()" let-one>
            <div>{{ countText(one.count) }}</div>
            <ul>
              @for (cancel of one.cancellations; track cancel.createdAt) {
                <li [class.muted]="!cancel.isCounted">
                  {{ moment(cancel.createdAt) }}, {{ cancel.from.city.ru }} →
                  {{ cancel.to.city.ru }}:
                  {{ cancelReason(cancel.reason) }}
                  @if (cancel.comment; as comment) {
                    ({{ comment }})
                  }
                  @if (!cancel.isCounted) {
                    · {{ t.notCounted }}
                  }
                </li>
              }
            </ul>
          </ng-template>
          <ng-template appColumn="actions" [rows]="rows()" let-one>
            @if (one.block && session.isAdmin()) {
              <button matButton="outlined" (click)="lift(one, one.block.id)">{{ t.lift }}</button>
            }
          </ng-template>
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
    section {
      overflow: hidden;
      border-radius: 22px;
      background: var(--card);
    }
    ul {
      margin: 4px 0;
      padding-left: 20px;
    }
    .notice {
      margin: 0;
      padding: 12px 16px;
      border-radius: 14px;
      background: var(--soft);
    }
  `,
})
export class BlocksPage {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);
  protected readonly session = inject(Session);

  protected readonly t = adminTexts.blocks;
  protected readonly moment = momentText;
  protected readonly cancelReason = cancelReason;
  protected readonly lifted = signal<string | null>(null);
  protected readonly list = resource({
    loader: () => this.api.call('GET', '/blocks', { result: blocksSchema }),
  });
  protected readonly rows = computed(() => (this.list.hasValue() ? this.list.value().items : []));

  constructor() {
    refreshEvery(() => this.list.reload());
  }

  protected untilText = (until: string) => format(this.t.until, { date: momentText(until) });
  protected countText = (count: number) => format(this.t.count, { count });
  protected liftedText = (name: string) => format(this.t.lifted, { name });

  protected async lift({ name }: Driver, id: string): Promise<void> {
    this.lifted.set(null);
    const done = await askReason(this.dialog, {
      title: format(this.t.liftTitle, { name }),
      text: this.t.liftText,
      action: this.t.lift,
      run: (reason) =>
        this.api.call('POST', `/blocks/${id}/lift`, { body: { reason }, result: z.null() }),
    });
    if (!done) return;
    this.lifted.set(name);
    this.list.reload();
  }
}
