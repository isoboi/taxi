import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { Session } from '../core/session';
import { sectionsFor } from '../sections';

/** Пока сводки нет, сразу открываем первый раздел этой роли. */
export const toFirstSection: CanActivateFn = () => {
  const [staff, router] = [inject(Session).staff(), inject(Router)];
  const [first] = staff ? sectionsFor(staff.role) : [];
  return router.parseUrl(`/${first?.path ?? 'password'}`);
};
