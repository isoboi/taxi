import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  resource,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import {
  addDays,
  adminCitiesSchema,
  adminRoutesSchema,
  atDushanbe,
  CAR_SEATS,
  type FrontFallback,
  routeSeatPrices,
  type SeatNo,
  seatViewSchema,
  type SeatWish,
  serviceDay,
  shiftSchema,
  somoni,
  type StaffCar,
  type StaffRequest,
  staffRequestResultSchema,
  type StaffRequestResult,
  staffRequestSchema,
  staffSearchResultSchema,
  timeOfDaySchema,
  toMinutes,
  toTime,
} from '@taxi/shared';
import { z } from 'zod';
import { routeText } from '../catalog/catalog-texts';
import { Action } from '../core/action';
import { Api, RepeatKey } from '../core/api';
import { ApiFailure } from '../core/api-failure';
import { urlFilters } from '../core/url-filters';
import { Column, DataTable } from '../ui/data-table';
import { Load } from '../ui/load';
import { momentText } from '../ui/moment';
import { fitText, leaveText, priceText, toPhone } from './dispatcher-texts';
import { SeatHold } from './seat-hold';
import { SeatPicker } from './seat-picker';

const REFRESH_MS = 30_000;
const NEW = 'new';

// имени и телефона в адресе быть не должно
const filtersSchema = z.object({
  route: z.uuid().optional().catch(undefined),
  date: z.iso.date().optional().catch(undefined),
  time: timeOfDaySchema.optional().catch(undefined),
  shift: shiftSchema.optional().catch(undefined),
  seats: z.coerce.number().int().min(1).max(CAR_SEATS).optional().catch(undefined),
});
type Filters = z.infer<typeof filtersSchema>;

interface Booked extends StaffRequestResult {
  name: string;
  phone: string;
}

/** Заявка по звонку: docs/09-admin.md. */
@Component({
  imports: [
    Column,
    DataTable,
    FormsModule,
    Load,
    MatButton,
    MatFormFieldModule,
    MatInput,
    MatSelectModule,
    SeatPicker,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>{{ t.title }}</h1>
    <app-load [source]="setup">
      <div class="filters">
        <mat-form-field class="route" subscriptSizing="dynamic">
          <mat-label>{{ t.route }}</mat-label>
          <mat-select [value]="query().routeId" (valueChange)="change({ route: $event })">
            @for (one of routes(); track one.id) {
              <mat-option [value]="one.id">{{ routeText(one) }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
        <mat-form-field subscriptSizing="dynamic">
          <mat-label>{{ t.date }}</mat-label>
          <input
            #date
            matInput
            type="date"
            name="date"
            [min]="today"
            [max]="lastDay()"
            [value]="query().date"
            (change)="change({ date: date.value })"
          />
        </mat-form-field>
        <mat-form-field subscriptSizing="dynamic">
          <mat-label>{{ t.time }}</mat-label>
          <mat-select name="time" [value]="query().time" (valueChange)="change({ time: $event })">
            @for (one of times(); track one) {
              <mat-option [value]="one">{{ one }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
        <mat-form-field subscriptSizing="dynamic">
          <mat-label>{{ t.shift }}</mat-label>
          <mat-select [value]="query().shift" (valueChange)="change({ shift: $event })">
            @for (one of shifts; track one) {
              <mat-option [value]="one">{{ t.shifts[one] }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
        <mat-form-field subscriptSizing="dynamic">
          <mat-label>{{ t.count }}</mat-label>
          <mat-select [value]="query().seats" (valueChange)="change({ seats: $event })">
            @for (one of counts; track one) {
              <mat-option [value]="one">{{ one === 4 ? t.wholeCar : one }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
      </div>

      <div class="columns">
        <section>
          @if (query().time) {
            <app-load [source]="list">
              <app-data-table [rows]="rows()">
                <ng-template appColumn="leave" [title]="t.leave" [rows]="rows()" let-row>
                  <strong>{{ row.car ? leaveText(row.car.window) : t.newCar }}</strong>
                </ng-template>
                <ng-template appColumn="riders" [title]="t.riders" [rows]="rows()" let-row>
                  @if (row.car; as car) {
                    <div>{{ namesOf(car) }}</div>
                    <div class="muted">
                      {{ car.driver ? car.driver.name + ', ' + car.driver.model : t.noDriverYet }}
                    </div>
                  } @else {
                    <span class="muted">{{ t.newCarHint }}</span>
                  }
                </ng-template>
                <ng-template appColumn="fit" [title]="t.fit" [rows]="rows()" let-row>
                  {{ row.car ? fitOf(row.car) : t.onTime }}
                </ng-template>
                <ng-template appColumn="price" [title]="t.sum" [rows]="rows()" let-row>
                  {{ priceOf(row.car) }}
                </ng-template>
                <ng-template appColumn="choose" [rows]="rows()" let-row>
                  <button
                    [matButton]="row.id === chosen() ? 'filled' : 'outlined'"
                    [disabled]="picking.busy() || saving.busy()"
                    [attr.aria-pressed]="row.id === chosen()"
                    (click)="choose(row.id)"
                  >
                    {{ row.id === chosen() ? t.chosen : t.choose }}
                  </button>
                </ng-template>
              </app-data-table>
            </app-load>
          } @else {
            <p class="muted">{{ t.askTime }}</p>
          }
        </section>

        <section class="person">
          @if (booked(); as done) {
            <div role="status" class="done">
              <h2>{{ t.done }}</h2>
              <p>
                <strong>{{ done.name }}</strong>, {{ done.phone }}
              </p>
              <p>{{ seatNames(done) }} · {{ sumText(done.price) }}</p>
              <p>{{ t.leave }}: {{ doneTime(done) }}</p>
              <p>{{ peopleText(done) }}</p>
              <p class="muted">{{ t.smsSent }}</p>
            </div>
            <button matButton="filled" (click)="next()">{{ t.nextCall }}</button>
          } @else {
            <form (ngSubmit)="submit()">
              <mat-form-field subscriptSizing="dynamic">
                <mat-label>{{ t.phone }}</mat-label>
                <input matInput name="phone" type="tel" autocomplete="off" [(ngModel)]="phone" />
                <mat-hint>{{ t.phoneHint }}</mat-hint>
              </mat-form-field>
              @if (person(); as one) {
                <p class="muted">{{ accountText(one.name) }}</p>
                @if (one.restrictedUntil; as until) {
                  <p class="warning" role="alert">{{ restrictedText(until) }}</p>
                }
              }
              <mat-form-field subscriptSizing="dynamic">
                <mat-label>{{ t.name }}</mat-label>
                <input matInput name="name" maxlength="50" autocomplete="off" [(ngModel)]="name" />
              </mat-form-field>

              @if (chosen() === null) {
                <p class="muted">{{ t.chooseCar }}</p>
              } @else if (car(); as car) {
                <app-seat-picker
                  [car]="car"
                  [disabled]="picking.busy() || saving.busy()"
                  (press)="toggle(car, $event)"
                />
                <p class="muted">
                  @if (hold.left(); as left) {
                    {{ holdText(left) }}
                  } @else {
                    {{ pickText() }}
                  }
                </p>
              } @else if (chosen() === 'new') {
                @if (query().seats < 4) {
                  <mat-form-field subscriptSizing="dynamic">
                    <mat-label>{{ t.wish }}</mat-label>
                    <mat-select name="wish" [(ngModel)]="wish">
                      @for (one of wishes; track one) {
                        <mat-option [value]="one">{{ t.wishes[one] }}</mat-option>
                      }
                    </mat-select>
                  </mat-form-field>
                }
              } @else {
                <p class="muted">{{ t.gone }}</p>
              }
              @if (picking.error() ?? saving.error(); as text) {
                <p class="error" role="alert">{{ text }}</p>
              }
              @if (sum(); as text) {
                <p>
                  {{ t.sum }}: <strong>{{ text }}</strong>
                </p>
              }
              <button
                matButton="filled"
                type="submit"
                [disabled]="!body() || picking.busy() || saving.busy()"
              >
                {{ t.submit }}
              </button>
            </form>
          }
        </section>
      </div>
    </app-load>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    .filters {
      display: grid;
      grid-template-columns: 2fr repeat(4, 1fr);
      gap: 16px;
      margin-bottom: 24px;
    }
    .columns {
      display: grid;
      grid-template-columns: 1fr 360px;
      gap: 24px;
      align-items: start;
    }
    section {
      min-width: 0;
      overflow: hidden;
      border-radius: 22px;
      background: var(--card);
    }
    section > p {
      padding: 32px;
    }
    p,
    h2 {
      margin: 0;
    }
    h2 {
      font-size: 19px;
    }
    .person {
      padding: 24px;
    }
    form,
    .done {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .done {
      margin-bottom: 24px;
    }
    .warning {
      padding: 12px 16px;
      border-radius: 14px;
      background: var(--waitBg);
      color: var(--waitText);
    }
  `,
})
export class DispatcherPage {
  private readonly api = inject(Api);
  private readonly repeat = new RepeatKey();

  protected readonly t = adminTexts.dispatcher;
  protected readonly routeText = routeText;
  protected readonly leaveText = leaveText;
  protected readonly shifts = shiftSchema.options;
  protected readonly counts = [1, 2, 3, 4];
  protected readonly wishes = [
    'any',
    'back',
    'front',
    'only_front',
  ] as const satisfies (keyof typeof this.t.wishes)[];
  protected readonly today = serviceDay(new Date());
  protected readonly filters = urlFilters(filtersSchema);

  protected readonly setup = resource({
    loader: async () => {
      const [rules, routes, cities] = await Promise.all([
        this.api.bookingRules(),
        this.api.call('GET', '/routes', { result: adminRoutesSchema }),
        this.api.call('GET', '/cities', { result: adminCitiesSchema }),
      ]);
      // MEET-4: чего нет в поиске приложения, того нет и здесь
      const open = new Set(cities.flatMap(({ id, isActive }) => (isActive ? [id] : [])));
      const isOpen = (route: (typeof routes)[number]) =>
        route.isActive && open.has(route.from.cityId) && open.has(route.to.cityId);
      return { rules, routes: routes.filter(isOpen) };
    },
  });
  private readonly rules = computed(() =>
    this.setup.hasValue() ? this.setup.value().rules : undefined,
  );
  protected readonly routes = computed(() =>
    this.setup.hasValue() ? this.setup.value().routes : [],
  );
  protected readonly lastDay = computed(() =>
    addDays(this.today, this.rules()?.bookingDaysAhead ?? 0),
  );
  protected readonly times = computed(() => {
    const rules = this.rules();
    if (!rules) return [];
    const [start, end] = [toMinutes(rules.dayStart), toMinutes(rules.dayEnd)];
    const count = Math.floor((end - start) / rules.timeStepMin) + 1;
    return Array.from({ length: count }, (_, i) => toTime(start + i * rules.timeStepMin));
  });
  protected readonly query = computed(() => {
    const { route, date, time, shift, seats } = this.filters.value();
    const all = this.routes();
    return {
      routeId: (all.find(({ id }) => id === route) ?? all[0])?.id,
      date: date ?? this.today,
      time,
      shift: shift ?? 'min60',
      seats: seats ?? 1,
    };
  });
  protected readonly list = resource({
    params: () => {
      const { routeId, time, ...rest } = this.query();
      return routeId && time ? { ...rest, routeId, time } : undefined;
    },
    loader: ({ params }) =>
      this.api.call('POST', '/requests/search', { body: params, result: staffSearchResultSchema }),
  });
  private readonly cars = computed(() => {
    if (!this.list.hasValue()) return [];
    const { items, later } = this.list.value();
    return [...items, ...later];
  });
  /** «Новая машина» всегда последней. */
  protected readonly rows = computed((): { id: string; car: StaffCar | null }[] => [
    ...this.cars().map((car) => ({ id: car.id, car })),
    { id: NEW, car: null },
  ]);

  protected readonly chosen = signal<string | null>(null);
  protected readonly car = computed(() => this.cars().find(({ id }) => id === this.chosen()));
  private readonly mine = computed(
    () => this.car()?.seats.filter(({ status }) => status === 'mine') ?? [],
  );
  protected readonly wish = signal<(typeof this.wishes)[number]>('any');
  protected readonly name = signal('');
  protected readonly phone = signal('');
  private readonly validPhone = computed(() => toPhone(this.phone()));
  protected readonly booked = signal<Booked | null>(null);

  protected readonly picking = new Action();
  protected readonly saving = new Action({
    TIME_CONFLICT: this.t.timeConflict,
    TOO_MANY_REQUESTS_ACTIVE: this.t.tooMany,
    FORBIDDEN: this.t.isDriver,
  });
  protected readonly hold = new SeatHold(this.api, () => {
    this.picking.error.set(this.t.holdExpired);
    this.list.reload();
  });

  /** CALL-1, CALL-2: спрашиваем отдельно, чтобы таблица не мигала, пока вводят телефон. */
  private readonly account = resource({
    params: () => {
      const phone = this.validPhone();
      const { routeId, date } = this.query();
      return phone && routeId ? { phone, routeId, date } : undefined;
    },
    loader: async ({ params }) => {
      const body = { ...params, time: this.rules()?.dayStart, shift: 'exact', seats: CAR_SEATS };
      const result = staffSearchResultSchema;
      return (await this.api.call('POST', '/requests/search', { body, result })).passenger;
    },
  });
  protected readonly person = computed(() =>
    this.account.hasValue() ? this.account.value() : null,
  );

  protected readonly sum = computed(() => {
    const { seats } = this.query();
    if (this.chosen() === NEW) return this.priceOf(null);
    const mine = this.mine();
    return mine.length === seats
      ? this.sumText(mine.reduce((sum, { price }) => sum + price, 0))
      : null;
  });
  /** undefined: заполнено не всё. */
  protected readonly body = computed((): StaffRequest | undefined => {
    const { routeId, date, time, shift, seats } = this.query();
    const rider = { name: this.name(), phone: this.validPhone() };
    const car = this.car();
    const mine = this.mine();
    if (car && mine.length !== seats) return undefined;
    return staffRequestSchema.safeParse(
      car
        ? {
            car: 'trip',
            tripId: car.id,
            seats: mine.map(({ seatNo }) => seatNo),
            search: { time, shift },
            seenTime: car.window,
            rider,
          }
        : this.chosen() === NEW && {
            car: 'new',
            routeId,
            date,
            time,
            shift,
            seatsCount: seats,
            ...this.wishOf(seats),
            rider,
          },
    ).data;
  });

  constructor() {
    const timer = setInterval(() => {
      // пока ждём ответ о месте, старый список затёр бы новый
      if (!this.picking.busy() && !this.saving.busy()) this.list.reload();
    }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      this.hold.stop();
    });
    // имя из аккаунта подставляем, но записанное вручную не трогаем. Телефон исправили: чужое имя убираем
    let filled = '';
    effect(() => {
      const name = this.person()?.name ?? '';
      const before = filled;
      filled = name;
      this.name.update((typed) => (typed === before ? name : typed));
    });
  }

  protected namesOf({ people, riders }: StaffCar): string {
    const names = riders.map(({ name, seats }) =>
      seats.length > 1 ? `${name} (${seats.length})` : name,
    );
    // люди водителя: имён у них нет
    const own = people - riders.reduce((sum, { seats }) => sum + seats.length, 0);
    if (own > 0) names.push(format(this.t.own, { count: own }));
    return names.join(', ') || this.t.empty;
  }

  protected fitOf({ window }: StaffCar): string {
    const { date, time } = this.query();
    return time ? fitText(window, atDushanbe(date, toMinutes(time))) : '';
  }

  protected priceOf(car: StaffCar | null): string {
    const { routeId, seats } = this.query();
    const route = this.routes().find(({ id }) => id === routeId);
    const free = car
      ? car.seats.filter(({ status }) => status === 'free' || status === 'mine')
      : (route ? routeSeatPrices(route) : []).map((price) => ({ price }));
    return priceText(
      free.map(({ price }) => price),
      seats,
    );
  }

  protected sumText = (dirams: number) => format(this.t.price, { sum: somoni(dirams) });
  protected accountText = (name: string) => format(this.t.hasAccount, { name });
  protected restrictedText = (until: string) =>
    format(this.t.restricted, { date: momentText(until) });
  protected holdText = (left: string) => format(this.t.holding, { left });
  protected pickText = () => format(this.t.pick, { count: this.query().seats });
  protected peopleText = ({ people }: Booked) => format(this.t.peopleInCar, { count: people });
  protected doneTime = ({ departsAt, window }: Booked) =>
    leaveText(departsAt ? { start: departsAt, end: departsAt } : window);
  protected seatNames = ({ seats }: Booked) => seats.map((one) => this.t.seats[one]).join(', ');

  /** Другое время или число мест: прежний выбор уже ни при чём. */
  protected change(patch: Partial<Filters>): void {
    if (this.booked()) this.next();
    this.letGo();
    this.filters.set({ ...patch, ...('date' in patch && { date: patch.date || undefined }) });
  }

  protected choose(id: string): void {
    if (this.booked()) this.next();
    if (id === this.chosen()) return;
    this.letGo();
    this.chosen.set(id);
  }

  protected toggle(car: StaffCar, seatNo: SeatNo): Promise<void> {
    this.saving.error.set(null);
    return this.picking.run(async () => {
      const mine = this.mine().map((seat) => seat.seatNo);
      const { seats: count } = this.query();
      const wanted = mine.includes(seatNo)
        ? mine.filter((one) => one !== seatNo)
        : // лишнее место меняем, а не добавляем
          [...mine, seatNo].slice(-count);
      try {
        if (wanted.length > 0) {
          const seats = await this.hold.take(car.id, wanted);
          // пока ждали ответ, выбрали другое: это место уже не нужно
          if (this.chosen() === car.id) this.show(car.id, seats);
          else await this.hold.release();
        } else {
          await this.hold.release();
          this.list.reload();
        }
      } catch (error) {
        this.refused(car.id, error);
        throw error;
      }
    });
  }

  protected submit(): Promise<void> {
    this.picking.error.set(null);
    return this.saving.run(async () => {
      const body = this.body();
      if (!body) return;
      try {
        const result = await this.repeat.run(body, (key) =>
          this.api.call('POST', '/requests', { body, key, result: staffRequestResultSchema }),
        );
        this.hold.forget();
        this.booked.set({ ...result, ...body.rider });
      } catch (error) {
        if (body.car === 'trip') this.refused(body.tripId, error);
        throw error;
      }
      this.list.reload();
    });
  }

  /** Следующий звонок: маршрут и день обычно те же, человек другой. */
  protected next(): void {
    this.booked.set(null);
    this.chosen.set(null);
    this.name.set('');
    this.phone.set('');
    this.wish.set('any');
  }

  private wishOf(seats: number): { seatWish: SeatWish; frontFallback?: FrontFallback } {
    if (seats === CAR_SEATS) return { seatWish: 'whole_car' };
    const wish = this.wish();
    // SEAT-9
    return wish === 'only_front'
      ? { seatWish: 'front', frontFallback: 'wait_front' }
      : { seatWish: wish };
  }

  private letGo(): void {
    this.picking.error.set(null);
    this.saving.error.set(null);
    this.chosen.set(null);
    // не дошло: место освободится само, а список покажет правду
    this.hold.release().then(
      () => this.list.reload(),
      () => undefined,
    );
  }

  /** SEAT-5: имя и телефон остаются, схема показывает, что занято на самом деле. */
  private refused(tripId: string, error: unknown): void {
    if (!(error instanceof ApiFailure) || error.code === 'NO_CONNECTION') return;
    if (error.code === 'HOLD_EXPIRED') this.hold.forget();
    const seats = z.array(seatViewSchema).safeParse(error.details['seats']);
    if (seats.success) this.show(tripId, seats.data);
    else this.list.reload();
  }

  private show(tripId: string, seats: StaffCar['seats']): void {
    const put = (cars: StaffCar[]) =>
      cars.map((car) => (car.id === tripId ? { ...car, seats } : car));
    this.list.update(
      (found) => found && { ...found, items: put(found.items), later: put(found.later) },
    );
  }
}
