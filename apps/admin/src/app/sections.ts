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
    path: '',
    title: adminTexts.summary.title,
    roles: ['dispatcher', 'moderator', 'admin'],
    load: () => import('./summary/summary-page').then((file) => file.SummaryPage),
  },
  {
    path: 'dispatcher',
    title: adminTexts.dispatcher.title,
    roles: ['dispatcher', 'admin'],
    load: () => import('./dispatcher/dispatcher-page').then((file) => file.DispatcherPage),
  },
  {
    path: 'trips',
    title: adminTexts.trips.title,
    roles: ['dispatcher', 'moderator', 'admin'],
    load: () => import('./trips/trips-page').then((file) => file.TripsPage),
  },
  {
    path: 'cases',
    title: adminTexts.cases.title,
    roles: ['dispatcher', 'moderator', 'admin'],
    load: () => import('./cases/cases-page').then((file) => file.CasesPage),
  },
  {
    path: 'drivers/review',
    title: adminTexts.drivers.title,
    roles: ['dispatcher', 'moderator', 'admin'],
    load: () => import('./drivers/drivers-page').then((file) => file.DriversPage),
  },
  {
    path: 'drivers/blocks',
    title: adminTexts.blocks.title,
    roles: ['dispatcher', 'moderator', 'admin'],
    load: () => import('./drivers/blocks-page').then((file) => file.BlocksPage),
  },
  {
    path: 'catalog/routes',
    title: adminTexts.catalog.routes,
    roles: ['dispatcher', 'moderator', 'admin'],
    load: () => import('./catalog/routes-page').then((file) => file.RoutesPage),
  },
  {
    path: 'catalog/prices',
    title: adminTexts.catalog.prices,
    roles: ['dispatcher', 'moderator', 'admin'],
    load: () => import('./catalog/prices-page').then((file) => file.PricesPage),
  },
  {
    path: 'catalog/places',
    title: adminTexts.catalog.places,
    roles: ['dispatcher', 'moderator', 'admin'],
    load: () => import('./catalog/places-page').then((file) => file.PlacesPage),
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
