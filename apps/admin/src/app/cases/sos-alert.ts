import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButton } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { adminTexts } from '@taxi/i18n/admin';
import { attentionTakenSchema, type SosEntry, sosPageSchema } from '@taxi/shared';
import { Action } from '../core/action';
import { Api } from '../core/api';
import { Siren } from '../core/siren';
import { StaffLive } from '../core/staff-live';
import { caseRoute, caseTime } from '../summary/case-texts';

/** Событие могло потеряться, поэтому спрашиваем и сами. Без связи чаще: A-16, не дольше 10 секунд. */
const LIVE_MS = 30_000;
const ALONE_MS = 5_000;

/** A-16. SOS, который никто не взял: красная полоса и звук на любой странице админки. */
@Component({
  selector: 'app-sos-alert',
  imports: [MatButton, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (siren.isBlocked()) {
      <div class="quiet" role="status">
        <span>{{ t.soundOff }}</span>
        <button matButton="outlined" (click)="siren.unblock()">{{ t.soundOn }}</button>
      </div>
    }
    <div role="alert">
      @for (one of waiting(); track one.id) {
        <div class="sos">
          <strong>{{ t.alert }}</strong>
          <span>{{ caseTime(one) }}</span>
          <span>{{ one.person.name }}</span>
          @if (one.person.phone; as phone) {
            <a [href]="'tel:' + phone">{{ phone }}</a>
          }
          <span>{{ caseRoute(one) }}</span>
          <span class="actions">
            <a routerLink="/cases">{{ t.open }}</a>
            <button matButton="filled" [disabled]="action.busy()" (click)="take(one)">
              {{ t.take }}
            </button>
          </span>
        </div>
      }
    </div>
    @if (action.error(); as text) {
      <p class="error" role="alert">{{ text }}</p>
    }
  `,
  styles: `
    :host {
      position: sticky;
      top: 0;
      z-index: 10;
      display: block;
    }
    .sos,
    .quiet {
      display: flex;
      align-items: center;
      gap: 16px;
      margin-bottom: 16px;
      padding: 12px 16px;
      border-radius: 14px;
    }
    .quiet {
      background: var(--waitBg);
      color: var(--waitText);
    }
    .sos {
      background: var(--danger);
      color: var(--onDanger);
    }
    .sos a {
      color: inherit;
    }
    .actions {
      display: flex;
      align-items: center;
      gap: 16px;
      margin-left: auto;
    }
  `,
})
export class SosAlert {
  private readonly api = inject(Api);
  private readonly live = inject(StaffLive);
  protected readonly siren = inject(Siren);

  protected readonly t = adminTexts.cases;
  protected readonly caseRoute = caseRoute;
  protected readonly caseTime = caseTime;
  protected readonly waiting = signal<SosEntry[]>([]);
  protected readonly action = new Action();
  private readonly hasFailed = signal(false);
  private isChecking = false;
  private isStale = false;

  constructor() {
    this.live.changed.pipe(takeUntilDestroyed()).subscribe(() => void this.check());
    // и в закрытой вкладке тоже: звук нужен как раз тогда, когда на админку не смотрят
    effect((onCleanup) => {
      const every = this.live.isReady() && !this.hasFailed() ? LIVE_MS : ALONE_MS;
      const timer = setInterval(() => void this.check(), every);
      onCleanup(() => clearInterval(timer));
    });
    effect(() => (this.waiting().length > 0 ? this.siren.start() : this.siren.stop()));
    inject(DestroyRef).onDestroy(() => this.siren.stop());
    void this.check();
  }

  protected take({ id }: SosEntry): Promise<void> {
    return this.action.run(async () => {
      try {
        const result = attentionTakenSchema;
        await this.api.call('POST', `/attention/sos/${id}/take`, { result });
      } finally {
        // не взяли: случай мог взять или решить другой
        await this.check();
      }
    });
  }

  private async check(): Promise<void> {
    // событие пришло, пока ждём прошлый ответ: в нём этого случая может ещё не быть
    this.isStale = true;
    if (this.isChecking) return;
    this.isChecking = true;
    try {
      while (this.isStale) {
        this.isStale = false;
        const query = { status: 'open', limit: 100 };
        const { items } = await this.api.call('GET', '/sos', { query, result: sosPageSchema });
        this.waiting.set(items);
      }
      this.hasFailed.set(false);
    } catch {
      // прежние SOS остаются на экране, скоро спросим снова
      this.hasFailed.set(true);
    } finally {
      this.isChecking = false;
    }
  }
}
