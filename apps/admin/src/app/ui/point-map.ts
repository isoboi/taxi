import { DOCUMENT } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  type ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { adminTexts } from '@taxi/i18n/admin';
import type { Map as LibreMap, Marker } from 'maplibre-gl';
import { Api } from '../core/api';

export interface Point {
  lat: number;
  lng: number;
}

/** Весь Таджикистан: точки ещё нет и смотреть больше не на что. */
const COUNTRY = { center: { lat: 38.9, lng: 70.5 }, zoom: 6 };
const CITY_ZOOM = 12;
const PLACE_ZOOM = 15;

/**
 * Точка на карте. Карта с чужого сервера, поэтому без неё всё должно работать: не загрузилась,
 * покажем пояснение, а координаты есть рядом числами.
 */
@Component({
  selector: 'app-point-map',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (isBroken()) {
      <p class="muted">{{ unavailable() }}</p>
    } @else {
      <div #box class="map" [class.pick]="canPick()"></div>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .map {
      height: 340px;
      overflow: hidden;
      border-radius: 14px;
      background: var(--soft);
    }
    p {
      margin: 0;
      padding: 16px;
      border-radius: 14px;
      background: var(--soft);
    }
  `,
})
export class PointMap {
  private readonly api = inject(Api);
  private readonly document = inject(DOCUMENT);
  private readonly box = viewChild<ElementRef<HTMLElement>>('box');
  private readonly opened = signal<{ map: LibreMap; marker: Marker } | null>(null);
  private isGone = false;

  readonly point = input.required<Point | null>();
  /** Куда смотреть, пока точку не поставили. */
  readonly near = input<Point | null>(null);
  readonly canPick = input(false);
  /** Что за точка: услышит тот, кто не видит карту. */
  readonly label = input<string>(adminTexts.map.locale['Marker.Title']);
  readonly unavailable = input<string>(adminTexts.map.unavailable);
  readonly pick = output<Point>();

  protected readonly t = adminTexts.map;
  protected readonly isBroken = signal(false);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.isGone = true;
      this.opened()?.map.remove();
    });
    afterNextRender(() => {
      this.open().catch(() => this.isBroken.set(true));
    });
    effect(() => {
      const [opened, point] = [this.opened(), this.point()];
      if (!opened) return;
      const { map, marker } = opened;
      if (!point) {
        marker.remove();
        return;
      }
      marker.setLngLat(point).addTo(map);
      // координаты ввели числами или выбрали другой город
      if (!map.getBounds().contains(point)) map.jumpTo({ center: point, zoom: PLACE_ZOOM });
    });
  }

  private async open(): Promise<void> {
    const style = await this.api.mapStyleUrl();
    if (!style) {
      this.isBroken.set(true);
      return;
    }
    // большая библиотека: грузим, только когда карту правда открыли
    const { Map: LibreMap, Marker, NavigationControl, setWorkerUrl } = await import('maplibre-gl');
    const container = this.box()?.nativeElement;
    if (this.isGone || !container) return;
    this.addStyles();
    // сборщик переименовывает файлы, и сама библиотека свой обработчик не найдёт
    setWorkerUrl(new URL('maplibre-gl-worker.mjs', this.document.baseURI).href);

    const [point, near] = [this.point(), this.near()];
    const map = new LibreMap({
      container,
      style,
      locale: { ...this.t.locale, 'Marker.Title': this.label() },
      dragRotate: false,
      ...(point
        ? { center: point, zoom: PLACE_ZOOM }
        : near
          ? { center: near, zoom: CITY_ZOOM }
          : COUNTRY),
    });
    map.addControl(new NavigationControl({ showCompass: false }));
    let isReady = false;
    map.once('style.load', () => (isReady = true));
    map.on('error', () => {
      // не загрузился один кусочек: карта всё ещё полезна
      if (isReady || this.isGone) return;
      this.opened.set(null);
      this.isBroken.set(true);
      map.remove();
    });
    map.on('click', ({ lngLat }) => {
      if (!this.canPick()) return;
      const { lat, lng } = lngLat.wrap();
      // шесть знаков это десять сантиметров
      this.pick.emit({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
    });
    const color = getComputedStyle(container).getPropertyValue('--selected').trim();
    this.opened.set({ map, marker: new Marker(color ? { color } : {}) });
  }

  private addStyles(): void {
    if (this.document.getElementById('maplibre')) return;
    const link = this.document.createElement('link');
    link.id = 'maplibre';
    link.rel = 'stylesheet';
    link.href = 'maplibre.css';
    this.document.head.append(link);
  }
}
