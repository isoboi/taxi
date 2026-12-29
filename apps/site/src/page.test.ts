import type { Language } from '@taxi/i18n';
import { describe, expect, it } from 'vitest';
import { missing, renderPage, renderStyle, type SiteConfig } from './page.ts';

const empty: SiteConfig = {
  url: null,
  dispatcherPhone: null,
  company: null,
  email: null,
  stores: { passenger: { android: null, ios: null }, driver: { android: null, ios: null } },
};
const full: SiteConfig = {
  url: 'https://site.example/',
  dispatcherPhone: '+992 00 000 00 00',
  company: 'ООО «Пример» <&>',
  email: 'info@site.example',
  stores: {
    passenger: { android: 'https://play.example/p', ios: 'https://apple.example/p' },
    driver: { android: 'https://play.example/d', ios: 'https://apple.example/d' },
  },
};

describe.each<Language>(['ru', 'tg'])('страница %s', (language) => {
  it('есть приложения, диспетчер, правила, политика и удаление аккаунта', () => {
    const html = renderPage(language, empty);
    expect(html).toContain(`<html lang="${language}">`);
    for (const id of ['apps', 'dispatcher', 'rules', 'privacy', 'delete-account'])
      expect(html).toContain(`id="${id}"`);
    expect(html).not.toMatch(/undefined|\[object|\{\w+\}/);
    expect(html).not.toMatch(/рейс/i);
  });

  it('пока данных нет, не показывает пустых ссылок', () => {
    const html = renderPage(language, empty);
    expect(html).not.toMatch(/null|href=""|tel:|mailto:|Google Play<\/a>/);
  });

  it('показывает телефон, магазины и юрлицо из настроек', () => {
    const html = renderPage(language, full);
    expect(html).toContain('href="tel:+992000000000"');
    for (const app of Object.values(full.stores))
      for (const link of Object.values(app)) expect(html).toContain(`href="${link}"`);
    expect(html).toContain('ООО «Пример» &lt;&amp;&gt;');
    expect(html).toContain('hreflang="tg" href="https://site.example/tg/"');
  });
});

it('перечисляет, что заполнить до публикации', () => {
  expect(missing(empty)).toHaveLength(8);
  expect(missing(full)).toEqual([]);
});

it('каждый цвет в стилях есть в packages/tokens', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = renderStyle(await readFile(new URL('style.css', import.meta.url), 'utf8'));
  for (const [, name] of css.matchAll(/var\(--(\w+)\)/g)) expect(css).toContain(`  --${name}:`);
});
