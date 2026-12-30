import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { adminTexts } from '@taxi/i18n/admin';

export interface Phrase {
  /** Что видит сотрудник. */
  label: string;
  /** Что попадёт в поле: на языке того, кто будет читать. */
  text: string;
}

@Component({
  selector: 'app-phrases',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div role="group" [attr.aria-label]="t.reason.ready">
      @for (phrase of phrases(); track phrase.label) {
        <button type="button" (click)="choose.emit(phrase.text)">{{ phrase.label }}</button>
      }
    </div>
  `,
  styles: `
    div {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    button {
      padding: 6px 12px;
      border: 1px solid var(--line);
      border-radius: 12px;
      background: var(--soft);
      color: var(--text);
      font: inherit;
      font-size: 14px;
      text-align: left;
      cursor: pointer;
    }
    button:hover {
      border-color: var(--seatLine);
    }
  `,
})
export class Phrases {
  readonly phrases = input.required<Phrase[]>();
  readonly choose = output<string>();
  protected readonly t = adminTexts;
}
