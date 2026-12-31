import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MAT_DIALOG_DATA, type MatDialog, MatDialogModule } from '@angular/material/dialog';
import { adminTexts } from '@taxi/i18n/admin';
import type { Attention } from '@taxi/shared';
import type { ZodType } from 'zod';
import type { Api } from '../core/api';
import { type Point, PointMap } from '../ui/point-map';
import { askReason } from '../ui/reason-dialog';

export type SosCase = Extract<Attention['items'][number], { type: 'sos' }>;
const t = adminTexts.cases;

/** SAFE-7, REV-6: решить можно только с текстом. false: передумал. */
export async function resolveCase(
  dialog: MatDialog,
  api: Api,
  request: { path: string; body?: object; result: ZodType<unknown> },
): Promise<boolean> {
  const done = await askReason(dialog, {
    title: t.resolveTitle,
    text: t.resolveText,
    label: t.resolution,
    maxLength: 1000,
    action: t.resolve,
    isSafe: true,
    run: (resolution) =>
      api.call('PATCH', request.path, {
        body: { ...request.body, resolution },
        result: request.result,
      }),
  });
  return done !== undefined;
}

/** SAFE-1: где нажали SOS. */
export function showOnMap(dialog: MatDialog, { position, person }: SosCase): void {
  if (!position) return;
  dialog.open(SosMapDialog, { data: { position, name: person.name }, width: '720px' });
}

@Component({
  imports: [MatButton, MatDialogModule, PointMap],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ t.mapTitle }}: {{ data.name }}</h2>
    <mat-dialog-content>
      <app-point-map
        [point]="data.position"
        [label]="t.mapTitle"
        [unavailable]="t.mapUnavailable"
      />
      <p>{{ data.position.lat.toFixed(5) }}, {{ data.position.lng.toFixed(5) }}</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button matButton mat-dialog-close>{{ close }}</button>
    </mat-dialog-actions>
  `,
})
export class SosMapDialog {
  protected readonly data = inject<{ position: Point; name: string }>(MAT_DIALOG_DATA);
  protected readonly t = t;
  protected readonly close = adminTexts.close;
}
