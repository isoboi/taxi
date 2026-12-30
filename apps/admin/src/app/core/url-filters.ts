import { inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { map } from 'rxjs';
import { type ZodType } from 'zod';

type Patch<Filters> = { [Key in keyof Filters]?: Filters[Key] | undefined };

export interface UrlFilters<Filters> {
  value: Signal<Filters>;
  /** undefined убирает фильтр. Любой новый фильтр начинает список сначала. */
  set(patch: Patch<Filters>): void;
}

/**
 * Фильтры и страница таблицы живут в адресе: ссылку можно передать, «Назад» работает.
 * В schema у каждого поля нужен .catch(undefined): адрес могли испортить.
 */
export function urlFilters<Filters extends object>(schema: ZodType<Filters>): UrlFilters<Filters> {
  const [route, router] = [inject(ActivatedRoute), inject(Router)];
  const value = toSignal(route.queryParams.pipe(map((params) => schema.parse(params))), {
    requireSync: true,
  });
  return {
    value,
    set: (patch) => {
      const queryParams = Object.fromEntries(
        Object.entries({ cursor: undefined, ...patch }).map(([key, one]) => [
          key,
          one === '' || one === undefined ? null : one,
        ]),
      );
      void router.navigate([], {
        relativeTo: route,
        queryParams,
        queryParamsHandling: 'merge',
        // каждая буква поиска не должна становиться отдельным шагом «Назад»
        replaceUrl: !('cursor' in patch),
      });
    },
  };
}
