import { type Language, messages } from '@taxi/i18n';
import { themes } from '@taxi/tokens';

type Stores = { android: string | null; ios: string | null };

/** null значит «ещё не решено»: страница показывает «скоро», а не выдуманное значение. */
export type SiteConfig = {
  url: string | null;
  dispatcherPhone: string | null;
  company: string | null;
  email: string | null;
  stores: { passenger: Stores; driver: Stores };
};

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (text: string) => text.replace(/[&<>"']/g, (char) => entities[char] ?? char);
const list = (items: string[]) =>
  `<ul>${items.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>`;

/** Чего не хватает до публикации. */
export function missing(config: SiteConfig): string[] {
  const { stores, ...rest } = config;
  const flat = {
    ...rest,
    'stores.passenger.android': stores.passenger.android,
    'stores.passenger.ios': stores.passenger.ios,
    'stores.driver.android': stores.driver.android,
    'stores.driver.ios': stores.driver.ios,
  };
  return Object.entries(flat)
    .filter(([, value]) => !value)
    .map(([key]) => key);
}

export function renderPage(language: Language, config: SiteConfig): string {
  const { app, site: t } = messages[language];
  const root = language === 'ru' ? './' : '../';
  const other = language === 'ru' ? 'tg' : 'ru';
  const otherHref = language === 'ru' ? './tg/index.html' : '../index.html';
  const base = config.url?.replace(/\/$/, '');
  const phone = config.dispatcherPhone;
  const hasApps = Boolean(config.stores.passenger.android ?? config.stores.passenger.ios);

  const store = (label: string, href: string | null) =>
    href
      ? `<a class="button second" href="${esc(href)}">${esc(label)}</a>`
      : `<span class="soon">${esc(label)}: ${esc(t.soon)}</span>`;
  const appCard = (title: string, text: string, stores: Stores) => `
        <article class="card">
          <h3>${esc(title)}</h3>
          <p>${esc(text)}</p>
          <div class="stores">${store('Google Play', stores.android)}${store('App Store', stores.ios)}</div>
        </article>`;
  const call = phone
    ? `<a class="phone" href="tel:${esc(phone.replace(/[^+\d]/g, ''))}">${esc(phone)}</a>`
    : `<p class="soon">${esc(t.dispatcherSoon)}</p>`;
  const action = hasApps
    ? `<a class="button main" href="#apps">${esc(t.download)}</a>`
    : `<p class="status">${esc(t.notReady)}</p>`;
  const seat = (name: string, state: string, className: string) =>
    `<li class="seat ${className}"><span>${esc(name)}</span><b>${esc(state)}</b></li>`;
  const alternate = base
    ? `
    <link rel="canonical" href="${esc(base)}/${language === 'ru' ? '' : 'tg/'}" />
    <link rel="alternate" hreflang="ru" href="${esc(base)}/" />
    <link rel="alternate" hreflang="tg" href="${esc(base)}/tg/" />`
    : '';

  return `<!doctype html>
<html lang="${language}">
  <head>
    <meta charset="utf-8" />
    <title>${esc(app.name)}: ${esc(t.route)}</title>
    <meta name="description" content="${esc(t.lead)}" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="${themes.passenger.header}" />${alternate}
    <link rel="stylesheet" href="${root}style.css" />
  </head>
  <body>
    <header class="top">
      <div class="wrap bar">
        <strong class="name">${esc(app.name)}</strong>
        <a class="language" href="${otherHref}" lang="${other}" hreflang="${other}">${esc(t.otherLanguage)}</a>
      </div>
      <div class="wrap hero">
        <div>
          <p class="route">${esc(t.route)}</p>
          <h1>${esc(t.title)}</h1>
          <p class="lead">${esc(t.lead)}</p>
          ${action}
        </div>
        <figure class="car">
          <ul>
            ${seat(t.car.driver, t.car.driverState, 'driver')}
            ${seat(t.car.front, t.car.taken, 'taken')}
            ${seat(t.car.left, t.car.taken, 'taken')}
            ${seat(t.car.center, t.car.yours, 'yours')}
            ${seat(t.car.right, t.car.taken, 'taken')}
          </ul>
          <figcaption>${esc(t.car.caption)}</figcaption>
        </figure>
      </div>
      <svg class="hills" viewBox="0 0 390 80" preserveAspectRatio="none" aria-hidden="true"><path d="M0 80V52L58 22l44 26 62-42 70 50 48-28 56 32 52-24v44z" /></svg>
    </header>
    <main class="wrap">
      <section>
        <h2>${esc(t.howTitle)}</h2>
        <ol class="steps">${t.how.map((step) => `<li><h3>${esc(step.title)}</h3><p>${esc(step.text)}</p></li>`).join('')}</ol>
      </section>
      <section id="apps">
        <h2>${esc(t.appsTitle)}</h2>
        <div class="two">${appCard(t.passengerTitle, t.passengerText, config.stores.passenger)}${appCard(t.driverTitle, t.driverText, config.stores.driver)}
        </div>
      </section>
      <section id="dispatcher" class="card call">
        <div>
          <h2>${esc(t.dispatcherTitle)}</h2>
          <p>${esc(t.dispatcherText)}</p>
        </div>
        ${call}
      </section>
      <section id="rules">
        <h2>${esc(t.rulesTitle)}</h2>
        <div class="two">
          <div><h3>${esc(t.rulesPassengerTitle)}</h3>${list(t.rulesPassenger)}</div>
          <div><h3>${esc(t.rulesDriverTitle)}</h3>${list(t.rulesDriver)}</div>
        </div>
        <p class="note">${esc(t.rulesNote)}</p>
      </section>
      <section id="privacy">
        <h2>${esc(t.privacyTitle)}</h2>
        <p>${esc(t.privacyIntro)}</p>
        ${t.privacy.map((part) => `<h3>${esc(part.title)}</h3>${list(part.items)}`).join('\n        ')}
        <h3 id="delete-account">${esc(t.deleteTitle)}</h3>
        <p>${esc(t.deleteText)}</p>
      </section>
    </main>
    <footer>
      <div class="wrap">
        <nav><a href="#rules">${esc(t.rulesTitle)}</a><a href="#privacy">${esc(t.privacyTitle)}</a></nav>
        ${config.company ? `<p>${esc(config.company)}</p>` : ''}
        ${config.email ? `<p><a href="mailto:${esc(config.email)}">${esc(config.email)}</a></p>` : ''}
      </div>
    </footer>
  </body>
</html>
`;
}

export function renderStyle(css: string): string {
  const names = Object.entries(themes.passenger)
    .map(([name, value]) => `  --${name}: ${value};`)
    .join('\n');
  return `:root {\n${names}\n}\n${css}`;
}
