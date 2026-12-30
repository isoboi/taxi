import type { Type } from '@angular/core';
import { adminTexts } from '@taxi/i18n/admin';
import type { StaffRole } from '@taxi/shared';

export interface Section {
  path: string;
  title: string;
  /** Кому показывать: docs/09-admin.md, раздел 2. */
  roles: readonly StaffRole[];
  load: () => Promise<Type<unknown>>;
}

/** Готовые разделы. Отсюда и меню, и адреса, и права: новый раздел добавляют одной записью. */
export const SECTIONS: readonly Section[] = [
  {
    path: 'drivers/review',
    title: adminTexts.drivers.title,
    roles: ['dispatcher', 'moderator', 'admin'],
    load: () => import('./drivers/drivers-page').then((file) => file.DriversPage),
  },
  {
    path: 'staff',
    title: adminTexts.staff.title,
    roles: ['admin'],
    load: () => import('./staff/staff-page').then((file) => file.StaffPage),
  },
];

export const sectionsFor = (role: StaffRole) =>
  SECTIONS.filter((section) => section.roles.includes(role));
