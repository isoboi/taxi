import { computed, signal } from '@angular/core';
import { holdResultSchema, type HoldResult, type SeatNo } from '@taxi/shared';
import { z } from 'zod';
import type { Api } from '../core/api';

/** SEAT-2: что держит этот сотрудник и сколько осталось. Время считаем по часам сервера. */
export class SeatHold {
  private readonly current = signal<{ tripId: string; until: number } | null>(null);
  private readonly now = signal(Date.now());
  private readonly timer = setInterval(() => this.tick(), 1000);

  /** «2:59». null: ничего не держим. */
  readonly left = computed(() => {
    const current = this.current();
    if (!current) return null;
    const seconds = Math.max(0, Math.ceil((current.until - this.now()) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  });

  constructor(
    private readonly api: Api,
    private readonly expired: () => void,
  ) {}

  async take(tripId: string, seats: SeatNo[]): Promise<HoldResult['seats']> {
    const body = { seats };
    const result = await this.api.call('POST', `/trips/${tripId}/hold`, {
      body,
      result: holdResultSchema,
    });
    // часы компьютера могут врать, поэтому берём только разницу
    const lasts = Date.parse(result.expiresAt) - Date.parse(result.now);
    this.now.set(Date.now());
    this.current.set({ tripId, until: Date.now() + lasts });
    return result.seats;
  }

  async release(): Promise<void> {
    const current = this.current();
    if (!current) return;
    this.current.set(null);
    await this.api.call('DELETE', `/trips/${current.tripId}/hold`, { result: z.null() });
  }

  /** Места заняты заявкой или удержание уже не наше: отпускать нечего. */
  forget(): void {
    this.current.set(null);
  }

  /** Ушли со страницы. Не дошло: место освободится само. */
  stop(): void {
    clearInterval(this.timer);
    this.release().catch(() => undefined);
  }

  private tick(): void {
    const current = this.current();
    if (!current) return;
    this.now.set(Date.now());
    if (this.now() < current.until) return;
    this.current.set(null);
    this.expired();
  }
}
