import { DestroyRef, inject } from '@angular/core';

const REFRESH_MS = 30_000;

/** Список обновляется сам раз в полминуты, пока страница открыта и видна. */
export function refreshEvery(reload: () => void): void {
  const timer = setInterval(() => {
    if (!document.hidden) reload();
  }, REFRESH_MS);
  inject(DestroyRef).onDestroy(() => clearInterval(timer));
}
