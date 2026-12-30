import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { Session } from '../core/session';
import { sectionsFor } from '../sections';

/** Пока сводки нет, сразу открываем первый раздел этой роли. */
export const toFirstSection: CanActivateFn = () => {
  const [staff, router] = [inject(Session).staff(), inject(Router)];
  const [first] = staff ? sectionsFor(staff.role) : [];
  return first ? router.createUrlTree(['/', first.path]) : true;
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>{{ hello() }}</h1>
    <p class="muted">{{ t.soon }}</p>
  `,
})
export class Home {
  private readonly session = inject(Session);
  protected readonly t = adminTexts.home;
  protected readonly hello = computed(() =>
    format(this.t.title, { name: this.session.staff()?.name ?? '' }),
  );
}
