import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  linkedSignal,
  output,
  resource,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { type AdminDriver, adminDriverSchema } from '@taxi/shared';
import { firstValueFrom } from 'rxjs';
import { Action } from '../core/action';
import { Api, RepeatKey } from '../core/api';
import { ApiFailure } from '../core/api-failure';
import { Session } from '../core/session';
import { Load } from '../ui/load';
import { momentText } from '../ui/moment';
import { askReason } from '../ui/reason-dialog';
import {
  type AdminDocument,
  carText,
  type Check,
  checksFor,
  dayText,
  documentName,
  isExpired,
  phrases,
  waitingDocuments,
} from './driver-texts';
import { PhotoViewer, type ViewerData } from './photo-viewer';
import { Photos } from './photos';
import { type Retake, RetakeDialog, type RetakeData } from './retake-dialog';

/** Анкета одного водителя. На другого водителя создаётся заново: чужие снимки не останутся. */
@Component({
  selector: 'app-driver-card',
  imports: [Load, MatButton, MatCheckbox],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-load [source]="card">
      @if (driver(); as one) {
        <header>
          <div>
            <h2>{{ one.name }}</h2>
            <span class="tag" [class]="one.status">{{ t.state[one.status] }}</span>
          </div>
          <dl>
            <div>
              <dt>{{ t.phone }}</dt>
              <dd>
                <a [href]="'tel:' + one.phone">{{ one.phone }}</a>
              </dd>
            </div>
            <div>
              <dt>{{ t.car }}</dt>
              <dd>{{ car(one) ?? t.noCar }}</dd>
            </div>
            <div>
              <dt>{{ t.language }}</dt>
              <dd>{{ t.languages[one.language] }}</dd>
            </div>
            <div>
              <dt>{{ t.trips }}</dt>
              <dd>{{ one.tripsDone }}</dd>
            </div>
            <div>
              <dt>{{ t.rating }}</dt>
              <dd>{{ rating(one) }}</dd>
            </div>
          </dl>
          @if (one.reason; as reason) {
            <p>{{ fill(t.reason, { reason }) }}</p>
          }
          @if (one.blockedUntil; as until) {
            <p>{{ fill(t.blocked, { date: moment(until) }) }}</p>
          }
          @if (one.closedBy === 'DOCUMENT_EXPIRED') {
            <p>{{ t.closedExpired }}</p>
          }
        </header>
        @if (hasChanged()) {
          <p class="notice" role="status">{{ t.changed }}</p>
        }
        @if (one.documents; as documents) {
          <ul class="documents">
            @for (document of documents; track document.type) {
              <li [class.waiting]="document.status === 'pending'">
                <div class="photo">
                  @if (photos.url(document.fileKey); as url) {
                    <button
                      type="button"
                      [attr.aria-label]="fill(t.openLarge, { name: name(document.type) })"
                      (click)="enlarge(documents, document)"
                    >
                      <img [src]="url" [alt]="name(document.type)" />
                    </button>
                  } @else if (document.fileKey; as fileKey) {
                    @let photo = photos.get(fileKey);
                    @if (photo === 'loading') {
                      <span class="muted">{{ common.loading }}</span>
                    } @else {
                      @if (photo && 'error' in photo) {
                        <span role="alert">{{ photo.error }}</span>
                      }
                      <button matButton="outlined" type="button" (click)="photos.open(fileKey)">
                        {{ t.openPhoto }}
                      </button>
                    }
                  } @else {
                    <span class="muted">{{ t.noPhoto }}</span>
                  }
                </div>
                <div class="about">
                  <strong>{{ name(document.type) }}</strong>
                  <span class="tag" [class]="document.status">{{
                    t.docStatus[document.status]
                  }}</span>
                  @if (document.number; as number) {
                    <span>{{ fill(t.number, { number }) }}</span>
                  }
                  @if (document.expiresAt; as day) {
                    <span [class.late]="late(day)">{{
                      fill(late(day) ? t.untilExpired : t.until, { date: date(day) })
                    }}</span>
                  }
                  @if (document.reason !== one.reason && document.reason; as reason) {
                    <span>{{ fill(t.reason, { reason }) }}</span>
                  }
                  @if (document.sentAt; as sentAt) {
                    <span class="muted">{{ fill(t.sent, { date: moment(sentAt) }) }}</span>
                  }
                  @if (document.status === 'pending' && document.hasValid) {
                    <span class="muted">{{ t.hasValid }}</span>
                  }
                </div>
              </li>
            }
          </ul>
          @if (one.isWaiting) {
            <section class="decision">
              <h3>{{ t.checkTitle }}</h3>
              @for (check of checks(); track check) {
                <mat-checkbox [checked]="checked().has(check)" (change)="toggle(check)">{{
                  fill(t.checks[check], { plate: one.vehicle?.plate ?? '' })
                }}</mat-checkbox>
              }
              @if (unopened(); as list) {
                <p class="muted">{{ fill(t.unopened, { list }) }}</p>
              }
              @if (action.error(); as text) {
                <p class="error" role="alert">{{ text }}</p>
              }
              <div class="buttons">
                <button
                  matButton="filled"
                  type="button"
                  [disabled]="!canApprove() || action.busy()"
                  (click)="approve(one)"
                >
                  {{ t.approve }}
                </button>
                <button
                  matButton="outlined"
                  type="button"
                  [disabled]="action.busy()"
                  (click)="retake(one)"
                >
                  {{ t.retake }}
                </button>
                <button
                  matButton
                  type="button"
                  class="reject"
                  [disabled]="action.busy()"
                  (click)="reject(one)"
                >
                  {{ t.reject }}
                </button>
              </div>
            </section>
          }
        }
        @if (one.status === 'rejected' && canReopen()) {
          <section class="decision">
            <p class="muted">{{ t.reopenText }}</p>
            @if (reopening.error(); as text) {
              <p class="error" role="alert">{{ text }}</p>
            }
            <div class="buttons">
              <button
                matButton="filled"
                type="button"
                [disabled]="reopening.busy()"
                (click)="reopen(one)"
              >
                {{ t.reopen }}
              </button>
            </div>
          </section>
        }
      }
    </app-load>
  `,
  styles: `
    :host {
      display: block;
    }
    header,
    .decision {
      padding: 24px;
    }
    header > div {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    h2,
    h3 {
      margin: 0;
      font-size: 19px;
    }
    p {
      margin: 12px 0 0;
    }
    dl {
      display: flex;
      flex-wrap: wrap;
      gap: 12px 32px;
      margin: 16px 0 0;
    }
    dt {
      color: var(--muted);
      font-size: 14px;
    }
    dd {
      margin: 0;
    }
    a {
      color: inherit;
    }
    .notice {
      margin: 0 24px 16px;
      padding: 12px 16px;
      border-radius: 14px;
      background: var(--waitBg);
      color: var(--waitText);
    }
    .documents {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 16px;
      margin: 0;
      padding: 0 24px;
      list-style: none;
    }
    li {
      overflow: hidden;
      border: 1px solid var(--line);
      border-radius: 14px;
    }
    li.waiting {
      border-color: var(--holdLine);
    }
    .photo {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      height: 220px;
      background: var(--well);
      text-align: center;
    }
    .photo > button:not([matButton]) {
      width: 100%;
      height: 100%;
      padding: 0;
      border: 0;
      background: none;
      cursor: zoom-in;
    }
    img {
      width: 100%;
      height: 100%;
      object-fit: contain;
    }
    .about {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
      padding: 12px;
      overflow-wrap: anywhere;
      font-size: 14px;
    }
    .about strong {
      font-size: 16px;
    }
    .late {
      color: var(--dangerText);
      font-weight: 600;
    }
    .decision {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
    }
    .buttons {
      display: flex;
      gap: 12px;
      margin-top: 16px;
    }
    .reject {
      --mat-button-text-label-text-color: var(--dangerText);
    }
  `,
})
export class DriverCard {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly session = inject(Session);
  private readonly repeat = new RepeatKey();

  readonly id = input.required<string>();
  /** Очередь слева нужно обновить. */
  readonly changed = output();

  protected readonly common = adminTexts;
  protected readonly t = adminTexts.drivers;
  protected readonly fill = format;
  protected readonly name = documentName;
  protected readonly date = dayText;
  protected readonly moment = momentText;
  protected readonly late = (day: string) => isExpired(day);
  protected readonly car = carText;
  protected readonly photos = new Photos(this.api);
  protected readonly action = new Action({ VALIDATION: this.t.approveExpired });
  protected readonly reopening = new Action();

  protected readonly card = resource({
    params: () => this.id(),
    loader: ({ params }) =>
      this.api.call('GET', `/drivers/${params}`, { result: adminDriverSchema }),
  });
  protected readonly driver = computed(() =>
    this.card.hasValue() ? this.card.value() : undefined,
  );
  /** Что было на экране. Сменилось: галочки ставят заново. */
  private readonly shown = computed(() => {
    const driver = this.driver();
    return driver && JSON.stringify(seen(driver));
  });
  protected readonly checked = linkedSignal<string | undefined, ReadonlySet<Check>>({
    source: this.shown,
    computation: () => new Set(),
  });
  protected readonly hasChanged = linkedSignal({ source: this.id, computation: () => false });
  protected readonly checks = computed(() => {
    const driver = this.driver();
    return driver ? checksFor(driver) : [];
  });
  /** DOC-6: одобрить можно только то, что видел. */
  protected readonly unopened = computed(() => {
    const driver = this.driver();
    return (driver ? waitingDocuments(driver) : [])
      .filter(({ fileKey }) => !this.photos.url(fileKey))
      .map(({ type }) => documentName(type))
      .join(', ');
  });
  protected readonly canApprove = computed(
    () => this.unopened() === '' && this.checks().every((check) => this.checked().has(check)),
  );
  protected readonly canReopen = computed(() => {
    const role = this.session.staff()?.role;
    return role === 'dispatcher' || role === 'admin';
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.photos.close());
  }

  protected rating({ rating, reviews }: AdminDriver): string {
    if (rating === null) return this.t.noRating;
    return format(this.t.ratingValue, { rating: rating.toFixed(1).replace('.', ','), reviews });
  }

  protected toggle(check: Check): void {
    this.checked.update((checked) => {
      const next = new Set(checked);
      if (!next.delete(check)) next.add(check);
      return next;
    });
  }

  protected enlarge(documents: AdminDocument[], start: AdminDocument): void {
    this.dialog.open<PhotoViewer, ViewerData>(PhotoViewer, {
      data: { documents: documents.filter(({ fileKey }) => fileKey), start, photos: this.photos },
      width: '96vw',
      maxWidth: '96vw',
      height: '94vh',
    });
  }

  protected approve(driver: AdminDriver): Promise<void> {
    return this.action.run(async () => {
      const after = await this.decide(driver, { decision: 'approve' });
      this.finish(after, this.t.approved);
    });
  }

  protected async retake(driver: AdminDriver): Promise<void> {
    const opened = this.dialog.open<RetakeDialog, RetakeData, AdminDriver>(RetakeDialog, {
      data: {
        driver,
        run: (retake) => this.decide(driver, { decision: 'needs_photo', retake }),
      },
      width: '640px',
    });
    const after = await firstValueFrom(opened.afterClosed(), { defaultValue: undefined });
    if (after) this.finish(after, this.t.retakeDone);
  }

  protected async reject(driver: AdminDriver): Promise<void> {
    const done = await askReason(this.dialog, {
      title: format(this.t.rejectTitle, { name: driver.name }),
      text: this.t.rejectText,
      action: this.t.reject,
      hint: adminTexts.reason.language[driver.language],
      phrases: phrases('reject', driver.language),
      run: (reason) => this.decide(driver, { decision: 'reject', reason }),
    });
    if (done) this.finish(done.result, this.t.rejectDone);
  }

  protected reopen({ id }: AdminDriver): Promise<void> {
    return this.reopening.run(async () => {
      const after = await this.send(`/drivers/${id}/reopen`, {});
      this.finish(after, this.t.reopenDone);
    });
  }

  private decide(
    driver: AdminDriver,
    decision:
      | { decision: 'approve' }
      | { decision: 'needs_photo'; retake: Retake[] }
      | { decision: 'reject'; reason: string },
  ): Promise<AdminDriver> {
    return this.send(`/drivers/${driver.id}/decision`, { ...decision, ...seen(driver) });
  }

  private async send(path: string, body: object): Promise<AdminDriver> {
    try {
      return await this.repeat.run({ path, body }, (key) =>
        this.api.call('POST', path, { body, key, result: adminDriverSchema }),
      );
    } catch (error) {
      if (error instanceof ApiFailure && error.code === 'DOCUMENTS_CHANGED') this.refresh();
      throw error;
    }
  }

  /** Пока смотрели, анкета стала другой: решение по старой не нужно, показываем новую. */
  private refresh(): void {
    this.dialog.closeAll();
    this.hasChanged.set(true);
    this.card.reload();
    this.changed.emit();
  }

  private finish(after: AdminDriver, text: string): void {
    this.card.set(after);
    this.hasChanged.set(false);
    this.snack.open(text, undefined, { duration: 5000 });
    this.changed.emit();
  }
}

/** Сервер сверит: решение относится ровно к этим снимкам и этой машине. */
const seen = ({ documents, vehicle }: AdminDriver) => ({
  documents: (documents ?? []).flatMap(({ id }) => id ?? []),
  plate: vehicle?.plate ?? '',
});
