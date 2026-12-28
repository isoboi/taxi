import { Injectable } from '@nestjs/common';
import { serviceDay } from '@taxi/shared';

/** Единственный источник времени. В тестах его заменяет TestClock. */
@Injectable()
export class Clock {
  now(): Date {
    return new Date();
  }

  /** Сегодняшний день по Душанбе. */
  today(): string {
    return serviceDay(this.now());
  }
}
