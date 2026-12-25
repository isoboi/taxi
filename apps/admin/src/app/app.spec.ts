import { TestBed } from '@angular/core/testing';
import { messages } from '@taxi/i18n';
import { App } from './app';

it('показывает название сервиса', async () => {
  const fixture = TestBed.createComponent(App);
  await fixture.whenStable();
  const page = fixture.nativeElement as HTMLElement;
  expect(page.querySelector('h1')?.textContent).toBe(messages.ru.app.name);
});
