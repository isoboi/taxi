import { format, messages } from '@taxi/i18n';
import { addDays, serviceDay, serviceMinutes, toTime } from '@taxi/shared';
import { themes } from '@taxi/tokens';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Language } from '../../generated/prisma/enums.js';
import { isWithoutDriver } from '../trips/statuses.js';
import { arrivesAt, positionOf, trackInclude } from './arrival.js';

// SAFE-2: ни имён, ни телефонов: их здесь даже не читаем из базы
export const shareInclude = {
  ...trackInclude,
  route: {
    select: { durationMin: true, polyline: true, fromCity: true, toCity: true },
  },
  fromPlace: true,
  toPlace: true,
  vehicle: true,
} satisfies Prisma.TripInclude;
export type ShareRow = Prisma.TripGetPayload<{ include: typeof shareInclude }>;

export interface SharePage {
  language: Language;
  now: Date;
  /** Пропуск для своих стилей: чужие страница не выполнит. */
  nonce: string;
  mapStyleUrl: string | null;
  /** Обновление: линия дороги у страницы уже есть. */
  isRefresh: boolean;
}

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (text: string) => text.replace(/[&<>"']/g, (char) => entities[char] ?? char);

/** trip null: ссылки нет или она старая. */
export function renderSharePage(trip: ShareRow | null, page: SharePage): string {
  const { language, nonce } = page;
  const { app, share: t } = messages[language];
  return `<!doctype html>
<html lang="${language}">
  <head>
    <meta charset="utf-8" />
    <title>${esc(t.title)}. ${esc(app.name)}</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <meta name="theme-color" content="${colors.header}" />
    <link rel="icon" href="data:," />
    <link rel="stylesheet" href="/s/assets/map/maplibre-gl.css" />
    <style nonce="${nonce}">${STYLE}</style>
  </head>
  <body>
    <header><div class="wrap"><strong>${esc(app.name)}</strong></div></header>
    <main class="wrap">
      ${info(trip, page)}
      ${trip && !isOver(trip) ? mapBox(trip, page) : ''}
    </main>
    ${trip && !isOver(trip) ? '<script type="module" src="/s/assets/share.js"></script>' : ''}
  </body>
</html>
`;
}

const isOver = ({ status }: ShareRow) => status === 'completed' || status === 'cancelled';

function info(trip: ShareRow | null, { language, now }: SharePage): string {
  const { share: t } = messages[language];
  const over = (title: string, text: string) =>
    `<section id="info" class="card" data-over="1"><h1>${esc(title)}</h1><p>${esc(text)}</p></section>`;
  if (!trip) return over(t.gone, t.goneText);
  if (trip.status === 'completed') return over(t.completed, t.completedText);
  if (trip.status === 'cancelled') return over(t.cancelled, t.cancelledText);

  const { route, vehicle, departsAt } = trip;
  const isRu = language === 'ru';
  const city = ({ nameRu, nameTg }: { nameRu: string; nameTg: string }) => (isRu ? nameRu : nameTg);
  const path = `${city(route.fromCity)} → ${city(route.toCity)}`;
  const when = (at: Date) => moment(at, now, language);
  const row = (name: string, value: string, note = '') =>
    `<div><dt>${esc(name)}</dt><dd>${esc(value)}${note && `<small>${esc(note)}</small>`}</dd></div>`;

  const isMoving = trip.status === 'in_progress';
  const hasCar = vehicle && !isWithoutDriver(trip.status);
  const position = positionOf(trip);
  const arrives = arrivesAt(trip, now);
  const title = isMoving ? t.moving : hasCar ? t.waiting : t.searching;
  const at = position ? ` data-position="${position.lat},${position.lng}"` : '';
  return `<section id="info" class="card"${at}>
        <p class="path">${esc(path)}</p>
        <h1>${esc(title)}</h1>
        ${hasCar ? `<p class="plate">${esc(vehicle.plate)}</p><p>${esc(`${vehicle.model}, ${vehicle.color}`)}</p>` : ''}
        <dl>
          ${row(t.from, city(trip.fromPlace), !isMoving && departsAt ? format(t.departs, { when: when(departsAt) }) : '')}
          ${row(t.to, city(trip.toPlace), hasCar && arrives ? format(t.arrives, { when: when(arrives) }) : '')}
        </dl>
        ${isMoving ? `<p class="muted">${esc(position ? format(t.seen, { when: when(new Date(position.at)) }) : t.noPosition)}</p>` : ''}
      </section>`;
}

function mapBox(trip: ShareRow, { language, mapStyleUrl, isRefresh }: SharePage): string {
  const { share: t } = messages[language];
  const { fromPlace: from, toPlace: to, route } = trip;
  const data = {
    style: mapStyleUrl ?? '',
    line: isRefresh ? '' : (route.polyline ?? ''),
    from: `${from.lat},${from.lng}`,
    to: `${to.lat},${to.lng}`,
    color: colors.focus,
    gesture: t.gesture,
  };
  const attributes = Object.entries(data).map(([key, value]) => ` data-${key}="${esc(value)}"`);
  // координат ещё нет: карту откроет share.js, когда они появятся
  return `<div id="map" role="region" aria-label="${esc(t.map)}"${attributes.join('')} hidden></div>`;
}

/** «сегодня в 14:05». Время душанбинское, даже если близкий в другой стране. */
function moment(at: Date, now: Date, language: Language): string {
  const { push, search, months } = messages[language];
  const [day, today] = [serviceDay(at), serviceDay(now)];
  const [, month = 1, date = 1] = day.split('-').map(Number);
  const template =
    day === today ? push.today : day === addDays(today, 1) ? push.tomorrow : push.onDay;
  return format(template, {
    time: toTime(serviceMinutes(at)),
    date: format(search.dayMonth, { day: date, month: months[month - 1] ?? '' }),
  });
}

const colors = themes.passenger;
const STYLE = `
*{box-sizing:border-box}
body{margin:0;background:${colors.bg};color:${colors.text};font:17px/1.4 system-ui,sans-serif;overflow-wrap:anywhere}
.wrap{width:min(640px,100% - 32px);margin-inline:auto}
header{background:${colors.header};color:${colors.onHeader};padding:16px 0}
main{display:grid;gap:16px;padding:16px 0 32px}
.card{background:${colors.card};border-radius:22px;padding:20px}
h1{margin:0;font-size:26px;line-height:1.2}
p{margin:0}
h1+p{margin-top:8px}
.path{color:${colors.muted}}
.plate{margin-top:16px!important;font-size:32px;font-weight:700}
dl{display:grid;gap:12px;margin:20px 0 0}
dt{color:${colors.muted};font-size:14px}
dd{margin:0;font-weight:600}
small{display:block;font-size:16px;font-weight:400}
.muted{margin-top:16px;color:${colors.muted}}
#map{height:min(60vh,480px);border-radius:22px;overflow:hidden}
#map[hidden]{display:none}
`;
