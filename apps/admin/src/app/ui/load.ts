import { ChangeDetectionStrategy, Component, computed, input, type Resource } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatProgressBar } from '@angular/material/progress-bar';
import { adminTexts } from '@taxi/i18n/admin';
import { errorText } from '../core/action';

/** Загрузка, ошибка с «Повторить» и готово. Пусто показывает сама таблица. */
@Component({
  selector: 'app-load',
  imports: [MatButton, MatProgressBar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error(); as text) {
      <div class="problem">
        <p class="error" role="alert">{{ text }}</p>
        <button matButton="outlined" (click)="retry()">{{ t.retry }}</button>
      </div>
    } @else {
      <!-- обновление на месте не показываем: очередь обновляется сама каждые полминуты -->
      @if (source().status() === 'loading') {
        <mat-progress-bar mode="indeterminate" [attr.aria-label]="t.loading" />
      }
      @if (source().hasValue()) {
        <ng-content />
      }
    }
  `,
  styles: `
    .problem {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 16px;
      padding: 24px;
    }
  `,
})
export class Load {
  readonly source = input.required<Resource<unknown> & { reload(): boolean }>();
  protected readonly t = adminTexts;
  protected readonly error = computed(() => {
    const error = this.source().error();
    // resource оборачивает чужие ошибки, наша лежит в cause
    return error ? errorText(error.cause ?? error) : null;
  });

  protected retry(): void {
    this.source().reload();
  }
}
