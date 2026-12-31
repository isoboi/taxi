import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  resource,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { type AdminTrip, adminTripSchema } from '@taxi/shared';
import { z } from 'zod';
import { Api } from '../core/api';
import { Session } from '../core/session';
import { Column, DataTable } from '../ui/data-table';
import { Load } from '../ui/load';
import { momentText } from '../ui/moment';
import { askReason } from '../ui/reason-dialog';
import { refreshLive } from '../ui/refresh';
import { assignDriver } from './assign-dialog';
import {
  actorText,
  answerText,
  eventText,
  moneyText,
  noShowText,
  noticeText,
  reasonText,
  riderName,
  seatsText,
  TRIP_ERRORS,
  TRIP_TAGS,
  tripRoute,
  tripTime,
} from './trip-texts';

type Rider = AdminTrip['riders'][number];
const DELIVERY_TAGS = {
  pending: 'pending',
  sent: '',
  delivered: 'approved',
  failed: 'rejected',
  skipped: '',
};

/** Поездка целиком: кто едет, что было и что ещё можно сделать (NODRV-6, CANC-22, CANC-14). */
@Component({
  selector: 'app-trip-card',
  imports: [Column, DataTable, Load, MatButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-load [source]="source">
      @if (trip(); as one) {
        <header>
          <h2>{{ route(one) }}</h2>
          <span class="tag" [class]="tags[one.status]">{{ t.statuses[one.status] }}</span>
        </header>
        <dl>
          <div>
            <dt>{{ t.departure }}</dt>
            <dd>
              {{ time(one) }}
              @if (!one.departsAt && one.plannedAt; as at) {
                <div class="muted">{{ planned(at) }}</div>
              }
            </dd>
          </div>
          <div>
            <dt>{{ t.driver }}</dt>
            <dd>
              @if (one.driver; as driver) {
                {{ driver.name }}
                @if (driver.phone; as phone) {
                  <a [href]="'tel:' + phone">{{ phone }}</a>
                }
                @if (one.isDriverCar) {
                  <div class="muted">{{ t.ownCar }}</div>
                }
              } @else {
                {{ t.noDriver }}
              }
            </dd>
          </div>
          @if (one.plate; as plate) {
            <div>
              <dt>{{ t.car }}</dt>
              <dd>{{ plate }}</dd>
            </div>
          }
          @if (one.ownSeats.length > 0) {
            <div>
              <dt>{{ t.ownSeats }}</dt>
              <dd>{{ seats(one.ownSeats) }}</dd>
            </div>
          }
          @if (one.surcharge > 0) {
            <div>
              <dt>{{ t.surcharge }}</dt>
              <dd>{{ money(one.surcharge) }}</dd>
            </div>
          }
        </dl>
        @if (session.canHelp() && (one.canAssign || one.canCancel)) {
          <div class="actions">
            @if (one.canAssign) {
              <button matButton="filled" (click)="assign(one)">
                {{ one.driver ? t.replace : t.assign }}
              </button>
            }
            @if (one.canCancel) {
              <button matButton="outlined" (click)="cancel(one)">{{ t.cancel }}</button>
            }
          </div>
        }

        <h3>{{ t.riders }}</h3>
        <ul class="riders">
          @for (rider of one.riders; track rider.requestId) {
            <li>
              <div>
                <strong>{{ rider.name }}</strong>
                <a [href]="'tel:' + rider.phone">{{ rider.phone }}</a>
                @if (rider.bookedBy; as who) {
                  <div class="muted">
                    {{ bookedBy(who.name) }}
                    @if (who.phone; as phone) {
                      <a [href]="'tel:' + phone">{{ phone }}</a>
                    }
                  </div>
                } @else if (!rider.hasAccount) {
                  <div class="muted">{{ t.noAccount }}</div>
                }
              </div>
              <div>
                @if (rider.seats.length > 0) {
                  {{ seats(rider.seats) }}
                  <div>{{ money(rider.price) }}</div>
                } @else {
                  <span class="muted">{{ t.noSeats }}</span>
                }
              </div>
              <div>
                {{ t.riderStatuses[rider.status] }}
                @if (rider.confirmedAt; as at) {
                  <div class="muted">{{ confirmed(at) }}</div>
                }
                @for (missed of rider.noShows; track missed.id) {
                  <div class="muted">
                    {{ missed.removedAt ? removed(missed.removeReason) : noShow(missed) }}
                  </div>
                }
              </div>
              @if (session.canHelp()) {
                <div class="buttons">
                  @if (rider.canRelease) {
                    <button matButton (click)="release(rider)">{{ t.release }}</button>
                  }
                  @for (missed of rider.noShows; track missed.id) {
                    @if (!missed.removedAt) {
                      <button matButton (click)="removeNoShow(rider, missed.id)">
                        {{ t.removeNoShow }}
                      </button>
                    }
                  }
                </div>
              }
            </li>
          } @empty {
            <li class="muted">{{ common.dispatcher.empty }}</li>
          }
        </ul>

        <h3>{{ t.history }}</h3>
        <ol>
          @for (event of one.events; track event.id) {
            <li>
              <span class="muted">{{ moment(event.at) }}</span>
              <div>
                {{ eventText(event) }}{{ about(event) }}
                <div class="muted">
                  {{ actorText(event.actor) }}
                  @if (reasonText(event); as reason) {
                    <span class="text">· {{ reason }}</span>
                  }
                </div>
              </div>
            </li>
          }
        </ol>

        <h3>{{ t.questions }}</h3>
        <ol>
          @for (question of one.questions; track question.id) {
            <li>
              <span class="muted">{{ moment(question.askedAt) }}</span>
              <div>
                {{ question.requestId ? name(question.requestId) : t.toDriver }}:
                {{ t.questionTypes[question.type] }}
                <div class="muted">
                  {{ answerText(question) ?? t.questionStatuses[question.status] }}
                  @if (question.answeredBy; as who) {
                    · {{ writtenBy(who) }}
                  }
                  @if (question.answeredAt; as at) {
                    · {{ moment(at) }}
                  }
                </div>
              </div>
            </li>
          } @empty {
            <li class="muted">{{ t.noQuestions }}</li>
          }
        </ol>

        <h3>{{ t.notifications }}</h3>
        @if (one.notifications.length === 0) {
          <p class="muted">{{ t.noNotifications }}</p>
        } @else {
          <app-data-table [rows]="one.notifications">
            <ng-template appColumn="to" [title]="t.to" [rows]="one.notifications" let-row>
              {{ row.to }}
              <div class="muted">{{ moment(row.sentAt ?? row.createdAt) }}</div>
            </ng-template>
            <ng-template appColumn="what" [title]="t.what" [rows]="one.notifications" let-row>
              {{ noticeText(row.type) }}
            </ng-template>
            <ng-template appColumn="channel" [title]="t.channel" [rows]="one.notifications" let-row>
              {{ t.channels[row.channel] }}
            </ng-template>
            <ng-template appColumn="status" [title]="t.delivery" [rows]="one.notifications" let-row>
              <span class="tag" [class]="deliveryTags[row.status]">
                {{ t.deliveries[row.status] }}
              </span>
            </ng-template>
          </app-data-table>
        }
      }
    </app-load>
  `,
  styles: `
    :host {
      display: block;
      padding: 24px;
    }
    header,
    .actions {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    h2,
    h3,
    p {
      margin: 0;
    }
    h2 {
      font-size: 19px;
    }
    h3 {
      margin: 32px 0 12px;
      font-size: 16px;
    }
    dl {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 16px;
      margin: 24px 0;
    }
    dt {
      color: var(--muted);
      font-size: 14px;
    }
    dd {
      margin: 4px 0 0;
    }
    ul,
    ol {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      padding: 12px 0;
      border-top: 1px solid var(--line);
    }
    /* пробел между именем и телефоном Angular убирает */
    .riders strong {
      margin-right: 8px;
    }
    .riders li:not(.muted) {
      display: grid;
      grid-template-columns: 1.3fr 1fr 1fr auto;
      gap: 16px;
    }
    ol li:not(.muted) {
      display: grid;
      grid-template-columns: 150px 1fr;
      gap: 16px;
    }
    .buttons {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
    }
    .text {
      overflow-wrap: anywhere;
    }
  `,
})
export class TripCard {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);
  protected readonly session = inject(Session);

  readonly id = input.required<string>();
  /** Поездка изменилась: список слева тоже нужно обновить. */
  readonly changed = output();

  protected readonly t = adminTexts.trips;
  protected readonly common = adminTexts;
  protected readonly tags = TRIP_TAGS;
  protected readonly deliveryTags = DELIVERY_TAGS;
  protected readonly route = tripRoute;
  protected readonly time = tripTime;
  protected readonly seats = seatsText;
  protected readonly money = moneyText;
  protected readonly moment = momentText;
  protected readonly noShow = noShowText;
  protected readonly eventText = eventText;
  protected readonly actorText = actorText;
  protected readonly reasonText = reasonText;
  protected readonly answerText = answerText;
  protected readonly noticeText = noticeText;

  protected readonly source = resource({
    params: () => this.id(),
    loader: ({ params }) => this.api.call('GET', `/trips/${params}`, { result: adminTripSchema }),
  });
  protected readonly trip = computed(() =>
    this.source.hasValue() ? this.source.value() : undefined,
  );

  constructor() {
    refreshLive(() => this.source.reload());
  }

  protected planned = (at: string) => format(this.t.planned, { time: momentText(at) });
  protected confirmed = (at: string) => format(this.t.confirmedAt, { time: momentText(at) });
  protected bookedBy = (name: string) => format(this.t.bookedBy, { name });
  protected writtenBy = (name: string) => format(this.t.writtenBy, { name });
  protected removed = (reason: string | null) => format(this.t.removed, { reason: reason ?? '' });

  protected name(requestId: string): string | null {
    const trip = this.trip();
    return trip ? riderName(trip, requestId) : null;
  }

  /** Кого это касается. Водитель, который сделал это сам, и так подписан ниже. */
  protected about({ requestId, driverName, actor }: AdminTrip['events'][number]): string {
    const name = requestId ? this.name(requestId) : actor.kind === 'driver' ? null : driverName;
    return name ? `: ${name}` : '';
  }

  protected async assign(trip: AdminTrip): Promise<void> {
    await assignDriver(this.dialog, trip);
    // и после отказа: водитель мог смениться, пока окно было открыто
    this.refresh();
  }

  protected cancel({ id, people }: AdminTrip): Promise<void> {
    return this.ask(`/trips/${id}/cancel`, {
      title: this.t.cancelTitle,
      text: format(this.t.cancelText, { count: people }),
      action: this.t.cancel,
    });
  }

  protected release({ requestId, name }: Rider): Promise<void> {
    return this.ask(`/requests/${requestId}/release`, {
      title: format(this.t.releaseTitle, { name }),
      text: this.t.releaseText,
      action: this.t.release,
    });
  }

  protected removeNoShow({ name }: Rider, id: string): Promise<void> {
    return this.ask(`/no-shows/${id}/remove`, {
      title: format(this.t.removeTitle, { name }),
      text: this.t.removeText,
      action: this.t.removeNoShow,
    });
  }

  private async ask(
    path: string,
    texts: { title: string; text: string; action: string },
  ): Promise<void> {
    await askReason(this.dialog, {
      ...texts,
      errors: TRIP_ERRORS,
      run: (reason) => this.api.call('POST', path, { body: { reason }, result: z.null() }),
    });
    this.refresh();
  }

  private refresh(): void {
    this.source.reload();
    this.changed.emit();
  }
}
