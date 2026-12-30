import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { adminTexts } from '@taxi/i18n/admin';
import { z } from 'zod';
import { urlFilters } from '../core/url-filters';
import { Column, DataTable } from './data-table';

@Component({
  imports: [Column, DataTable],
  template: `
    <app-data-table
      [rows]="rows"
      [cursor]="filters.value().cursor"
      [nextCursor]="filters.value().cursor ? null : 'c2'"
      (page)="filters.set({ cursor: $event })"
    >
      <ng-template appColumn="name" title="Имя" [rows]="rows" let-row>{{ row.name }}</ng-template>
    </app-data-table>
  `,
})
class Page {
  readonly rows = [{ name: 'Первый' }];
  readonly filters = urlFilters(
    z.object({ cursor: z.string().optional().catch(undefined), search: z.string().optional() }),
  );
}

it('страница таблицы в адресе, новый фильтр начинает сначала', async () => {
  TestBed.configureTestingModule({ providers: [provideRouter([{ path: '', component: Page }])] });
  const harness = await RouterTestingHarness.create();
  const page = await harness.navigateByUrl('/?search=а', Page);
  const router = TestBed.inject(Router);
  const buttons = () =>
    [...(harness.routeNativeElement?.querySelectorAll('button') ?? [])] as HTMLButtonElement[];
  const press = async (name: string) => {
    buttons()
      .find((one) => one.textContent.trim() === name)
      ?.click();
    await harness.fixture.whenStable();
  };
  expect(harness.routeNativeElement?.textContent).toContain('Первый');
  await press(adminTexts.table.next);
  expect(router.parseUrl(router.url).queryParams).toEqual({ search: 'а', cursor: 'c2' });
  expect(buttons().map((one) => one.disabled)).toEqual([false, true]);
  await press(adminTexts.table.first);
  expect(router.parseUrl(router.url).queryParams).toEqual({ search: 'а' });

  await press(adminTexts.table.next);
  page.filters.set({ search: 'б' });
  await harness.fixture.whenStable();
  expect(router.parseUrl(router.url).queryParams).toEqual({ search: 'б' });
});
