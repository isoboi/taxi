import { DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { StaffLive } from '../core/staff-live';

const REFRESH_MS = 30_000;

/** Список обновляется сам раз в полминуты, пока страница открыта и видна. */
export function refreshEvery(reload: () => void): void {
  const timer = setInterval(() => {
    if (!document.hidden) reload();
  }, REFRESH_MS);
  inject(DestroyRef).onDestroy(() => clearInterval(timer));
}

/** То же для случаев: ещё и сразу, когда что-то изменилось. */
export function refreshLive(reload: () => void): void {
  refreshEvery(reload);
  inject(StaffLive).changed.pipe(takeUntilDestroyed()).subscribe(reload);
}
