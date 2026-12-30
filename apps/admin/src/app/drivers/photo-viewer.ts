import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { type AdminDocument, dayText, documentName } from './driver-texts';
import type { Photos } from './photos';

export interface ViewerData {
  documents: AdminDocument[];
  start: AdminDocument;
  photos: Photos;
}

const MAX_ZOOM = 5;

/** Снимок на весь экран: приблизить, повернуть, перейти к соседнему. */
@Component({
  imports: [MatButton, MatDialogModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown.arrowleft)': 'go(-1)',
    '(document:keydown.arrowright)': 'go(1)',
  },
  template: `
    <header>
      <div>
        <h2>{{ name() }}</h2>
        <span class="muted">{{ about() }}</span>
      </div>
      <button matButton [disabled]="index() === 0" (click)="go(-1)">{{ t.previous }}</button>
      <button matButton [disabled]="index() === data.documents.length - 1" (click)="go(1)">
        {{ t.next }}
      </button>
      <button matButton [disabled]="zoom() <= 1" (click)="scale(-0.5)">{{ t.zoomOut }}</button>
      <button matButton [disabled]="zoom() >= max" (click)="scale(0.5)">{{ t.zoomIn }}</button>
      <button matButton (click)="turn.set(turn() + 90)">{{ t.rotate }}</button>
      <button matButton="filled" mat-dialog-close cdkFocusInitial>{{ t.close }}</button>
    </header>
    <!-- прокрутка вместо перетаскивания: работает и мышью, и с клавиатуры -->
    <div class="stage" tabindex="0" (dblclick)="zoom.set(zoom() > 1 ? 1 : 2)">
      @if (url(); as src) {
        <div class="paper" [style.width.%]="zoom() * 100" [style.height.%]="zoom() * 100">
          <img
            [src]="src"
            [alt]="name()"
            [class.sideways]="turn() % 180 !== 0"
            [style.rotate.deg]="turn()"
          />
        </div>
      } @else if (error(); as text) {
        <p class="error" role="alert">{{ text }}</p>
      } @else {
        <p class="muted">{{ loading }}</p>
      }
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
    }
    header {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 12px 16px;

      > div {
        flex: 1;
      }
    }
    h2 {
      margin: 0;
      font-size: 19px;
    }
    .stage {
      flex: 1;
      overflow: auto;
      background: var(--header);
    }
    .stage > p {
      margin: 32px;
    }
    .paper {
      display: flex;
      align-items: center;
      justify-content: center;
      container-type: size;
    }
    img {
      max-width: 100cqw;
      max-height: 100cqh;
      width: 100cqw;
      height: 100cqh;
      object-fit: contain;
    }
    /* повёрнутый снимок вписываем в те же границы */
    img.sideways {
      max-width: none;
      max-height: none;
      width: 100cqh;
      height: 100cqw;
    }
  `,
})
export class PhotoViewer {
  protected readonly data = inject<ViewerData>(MAT_DIALOG_DATA);
  protected readonly t = adminTexts.drivers.viewer;
  protected readonly loading = adminTexts.loading;
  protected readonly max = MAX_ZOOM;
  protected readonly index = signal(this.data.documents.indexOf(this.data.start));
  protected readonly zoom = signal(1);
  protected readonly turn = signal(0);
  private readonly current = computed(() => this.data.documents[this.index()] ?? this.data.start);
  protected readonly name = computed(() => documentName(this.current().type));
  protected readonly about = computed(() => {
    const { number, expiresAt } = this.current();
    return [
      number && format(adminTexts.drivers.number, { number }),
      expiresAt && format(adminTexts.drivers.until, { date: dayText(expiresAt) }),
    ]
      .filter(Boolean)
      .join(' · ');
  });
  protected readonly url = computed(() => this.data.photos.url(this.current().fileKey));
  protected readonly error = computed(() => {
    const photo = this.data.photos.get(this.current().fileKey);
    return typeof photo === 'object' && 'error' in photo ? photo.error : null;
  });

  protected scale(by: number): void {
    this.zoom.update((zoom) => Math.min(MAX_ZOOM, Math.max(1, zoom + by)));
  }

  protected go(by: number): void {
    const next = this.data.documents[this.index() + by];
    if (!next?.fileKey) return;
    this.index.update((index) => index + by);
    this.zoom.set(1);
    this.turn.set(0);
    void this.data.photos.open(next.fileKey);
  }
}
