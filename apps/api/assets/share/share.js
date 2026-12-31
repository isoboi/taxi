// Страница для близких: карта и обновление без перезагрузки. Весь текст пишет сервер.
import { LngLatBounds, Map as LibreMap, Marker, setWorkerUrl } from './map/maplibre-gl.mjs';

const REFRESH_MS = 30_000;
const box = document.getElementById('map');
let info = document.getElementById('info');
let opened = null;

const pointOf = (text) => {
  const [lat, lng] = (text ?? '').split(',').map(Number);
  return text ? [lng, lat] : null;
};

/** Encoded Polyline, как в packages/shared/src/tracking.ts: та библиотека сюда не попадает. */
function decode(line) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const char of line) {
    const chunk = char.charCodeAt(0) - 63;
    value |= (chunk & 31) << shift;
    shift += 5;
    if (chunk < 32) {
      values.push(value & 1 ? ~(value >> 1) : value >> 1);
      value = shift = 0;
    }
  }
  const points = [];
  let [lat, lng] = [0, 0];
  for (let i = 0; i + 1 < values.length; i += 2) {
    lat += values[i];
    lng += values[i + 1];
    points.push([lng / 1e5, lat / 1e5]);
  }
  return points;
}

function open(at) {
  const { style, line, from, to, color } = box.dataset;
  if (!style) return;
  setWorkerUrl(new URL('./map/maplibre-gl-worker.mjs', import.meta.url).href);
  box.hidden = false;
  const road = line ? decode(line) : [];
  const ends = [pointOf(from), pointOf(to)];
  const bounds = [at, ...ends].reduce((all, one) => all.extend(one), new LngLatBounds());
  const map = new LibreMap({
    container: box,
    style,
    bounds,
    fitBoundsOptions: { padding: 40 },
    dragRotate: false,
    // страницу листают одним пальцем, карту двигают двумя
    cooperativeGestures: matchMedia('(pointer: coarse)').matches,
    locale: {
      'CooperativeGesturesHandler.MobileHelpText': box.dataset.gesture,
      'Map.Title': box.getAttribute('aria-label'),
    },
  });
  let isReady = false;
  map.once('style.load', () => {
    isReady = true;
    if (road.length < 2) return;
    map.addSource('road', {
      type: 'geojson',
      data: {
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: road },
      },
    });
    map.addLayer({
      id: 'road',
      type: 'line',
      source: 'road',
      paint: { 'line-color': color, 'line-width': 4, 'line-opacity': 0.6 },
    });
  });
  map.on('error', () => {
    // не загрузился один кусочек: карта всё ещё полезна
    if (isReady) return;
    map.remove();
    box.hidden = true;
  });
  opened = { map, marker: new Marker({ color }).setLngLat(at).addTo(map) };
}

function show() {
  const at = pointOf(info.dataset.position);
  if (!at) {
    box.hidden = true;
    return;
  }
  if (!opened) return open(at);
  opened.marker.setLngLat(at);
  if (!opened.map.getBounds().contains(at)) opened.map.easeTo({ center: at });
}

async function refresh() {
  if (document.hidden) return;
  const url = new URL(location.href);
  url.searchParams.set('refresh', '1');
  const response = await fetch(url, { cache: 'no-store' });
  // ссылка больше не работает: сервер ответил страницей, на которой это написано
  if (!response.ok && response.status !== 404) return;
  const page = new DOMParser().parseFromString(await response.text(), 'text/html');
  const fresh = page.getElementById('info');
  if (!fresh) return;
  info.replaceWith(fresh);
  info = fresh;
  show();
  if (info.dataset.over) clearInterval(timer);
}

const timer = setInterval(() => void refresh().catch(() => undefined), REFRESH_MS);
document.addEventListener('visibilitychange', () => void refresh().catch(() => undefined));
if (info.dataset.over) clearInterval(timer);
show();
