import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { adminTexts } from '@taxi/i18n/admin';
import { type SeatNo, somoni, type StaffCar } from '@taxi/shared';

/** Схема салона, как SeatMap в приложении. В занятых местах имена: это рабочее место сотрудника. */
@Component({
  selector: 'app-seat-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="line">
      <div class="seat driver" [class.none]="!car().driver">
        <span class="muted">{{ t.driver }}</span>
        <span>{{ car().driver?.name ?? t.noDriver }}</span>
      </div>
      <span></span>
      @for (seat of front(); track seat.seatNo) {
        <button
          type="button"
          class="seat"
          [class]="seat.status"
          [disabled]="disabled() || !seat.canPress"
          [attr.aria-label]="seat.label"
          [attr.aria-pressed]="seat.status === 'mine'"
          (click)="press.emit(seat.seatNo)"
        >
          {{ seat.text }}
        </button>
      }
    </div>
    <div class="line">
      @for (seat of back(); track seat.seatNo) {
        <button
          type="button"
          class="seat"
          [class]="seat.status"
          [disabled]="disabled() || !seat.canPress"
          [attr.aria-label]="seat.label"
          [attr.aria-pressed]="seat.status === 'mine'"
          (click)="press.emit(seat.seatNo)"
        >
          {{ seat.text }}
        </button>
      }
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 16px;
      padding: 16px;
      border: 1px solid var(--line);
      border-radius: 32px;
      background: var(--well);
    }
    .line {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
    }
    .seat {
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 72px;
      padding: 4px;
      border: 2px solid var(--seatLine);
      border-radius: 18px;
      background: var(--seat);
      color: var(--text);
      font: inherit;
      font-size: 14px;
      text-align: center;
      overflow-wrap: anywhere;
    }
    button.seat:enabled {
      cursor: pointer;
    }
    .driver {
      background: var(--soft);
    }
    .none,
    .held {
      border-style: dashed;
    }
    .none {
      background: none;
    }
    .mine {
      border-color: var(--accent);
      background: var(--accent);
      color: var(--onAccent);
      font-weight: 600;
    }
    .held {
      border-color: var(--holdLine);
      background: var(--holdBg);
      color: var(--holdText);
    }
    .taken {
      border-color: var(--seatTaken);
      background: var(--seatTaken);
    }
  `,
})
export class SeatPicker {
  readonly car = input.required<StaffCar>();
  readonly disabled = input(false);
  readonly press = output<SeatNo>();

  protected readonly t = adminTexts.dispatcher;
  private readonly seats = computed(() => {
    const { seats, riders } = this.car();
    return seats.map(({ seatNo, status, price }) => {
      const rider = riders.find((one) => one.seats.includes(seatNo))?.name;
      const text =
        status === 'free' ? somoni(price) : (status === 'taken' && rider) || this.t.seat[status];
      const label = `${this.t.seats[seatNo]}, ${status === 'free' ? `${this.t.seat.free}, ` : ''}${text}`;
      return { seatNo, status, text, label, canPress: status === 'free' || status === 'mine' };
    });
  });
  // SEAT-1
  protected readonly front = computed(() => this.seats().filter(({ seatNo }) => seatNo === 1));
  protected readonly back = computed(() => this.seats().filter(({ seatNo }) => seatNo !== 1));
}
