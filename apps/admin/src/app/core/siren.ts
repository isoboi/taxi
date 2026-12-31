import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';

const PERIOD_SEC = 2;
/** Два тона по очереди: [частота, начало, конец]. */
const TONES = [
  [880, 0, 0.35],
  [660, 0.4, 0.75],
] as const;
const VOLUME = 0.5;

/** Сигнал SOS. Звук считаем сами: файл мог бы не загрузиться как раз тогда, когда нужен. */
@Injectable({ providedIn: 'root' })
export class Siren {
  private readonly context: AudioContext | null;
  private source: AudioBufferSourceNode | null = null;
  /** Браузер не даёт звуку играть, пока человек ничего не нажал на странице. */
  readonly isBlocked = signal(false);

  constructor() {
    const document = inject(DOCUMENT);
    const window = document.defaultView;
    this.context = window && 'AudioContext' in window ? new window.AudioContext() : null;
    const { context } = this;
    if (!context) return;
    const update = () => this.isBlocked.set(context.state !== 'running');
    context.addEventListener('statechange', update);
    update();
    // подойдёт любое нажатие, не только кнопка «Включить звук»
    for (const name of ['pointerdown', 'keydown'])
      document.addEventListener(name, () => this.unblock());
  }

  unblock(): void {
    // отказ не ошибка: кнопка просто останется на экране
    if (this.isBlocked()) this.context?.resume().catch(() => undefined);
  }

  /** Звучит, пока не выключат. Повтор делает сам браузер: таймеры в закрытой вкладке он тормозит. */
  start(): void {
    const { context } = this;
    if (!context || this.source) return;
    const source = context.createBufferSource();
    source.buffer = melody(context);
    source.loop = true;
    source.connect(context.destination);
    source.start();
    this.source = source;
  }

  stop(): void {
    this.source?.stop();
    this.source?.disconnect();
    this.source = null;
  }
}

function melody(context: AudioContext): AudioBuffer {
  const { sampleRate } = context;
  const buffer = context.createBuffer(1, PERIOD_SEC * sampleRate, sampleRate);
  const data = buffer.getChannelData(0);
  for (const [frequency, from, to] of TONES)
    for (let i = Math.round(from * sampleRate); i < to * sampleRate; i++) {
      const time = i / sampleRate;
      // плавно в начале и в конце, иначе слышны щелчки
      const edge = Math.min(1, (time - from) / 0.02, (to - time) / 0.02);
      data[i] = Math.sin(2 * Math.PI * frequency * time) * edge * VOLUME;
    }
  return buffer;
}
