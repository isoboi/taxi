import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChildren,
  Directive,
  inject,
  input,
  output,
  TemplateRef,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatTableModule } from '@angular/material/table';
import { adminTexts } from '@taxi/i18n/admin';

/**
 * Столбец: <ng-template appColumn="name" title="Имя" [rows]="rows()" let-row>. rows нужен только
 * для типа: без него row внутри был бы any.
 */
@Directive({ selector: 'ng-template[appColumn]' })
export class Column<Row> {
  readonly key = input.required<string>({ alias: 'appColumn' });
  readonly title = input('');
  readonly rows = input.required<readonly Row[]>();
  readonly template = inject<TemplateRef<{ $implicit: Row }>>(TemplateRef);

  // Angular читает только типы, поэтому параметры здесь не используются
  /* eslint-disable @typescript-eslint/no-unused-vars */
  static ngTemplateContextGuard<Row>(
    _: Column<Row>,
    context: unknown,
  ): context is { $implicit: Row } {
    return true;
  }
  /* eslint-enable @typescript-eslint/no-unused-vars */
}

@Component({
  selector: 'app-data-table',
  imports: [MatButton, MatTableModule, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <table mat-table [dataSource]="rows()">
      @for (column of columns(); track column.key()) {
        <ng-container [matColumnDef]="column.key()">
          <th mat-header-cell *matHeaderCellDef scope="col">{{ column.title() }}</th>
          <td mat-cell *matCellDef="let row">
            <ng-container
              [ngTemplateOutlet]="column.template"
              [ngTemplateOutletContext]="{ $implicit: row }"
            />
          </td>
        </ng-container>
      }
      <tr mat-header-row *matHeaderRowDef="keys()"></tr>
      <tr mat-row *matRowDef="let row; columns: keys()"></tr>
      <tr *matNoDataRow>
        <td class="empty muted" [attr.colspan]="keys().length">{{ t.table.empty }}</td>
      </tr>
    </table>
    @if (cursor() || nextCursor()) {
      <nav>
        <button matButton [disabled]="!cursor()" (click)="page.emit(undefined)">
          {{ t.table.first }}
        </button>
        <button matButton [disabled]="!nextCursor()" (click)="page.emit(nextCursor() ?? undefined)">
          {{ t.table.next }}
        </button>
      </nav>
    }
  `,
  styles: `
    table {
      background: transparent;
    }
    td {
      padding-block: 8px;
    }
    .empty {
      padding: 32px 16px;
      text-align: center;
    }
    nav {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      padding: 8px 16px;
    }
  `,
})
export class DataTable<Row> {
  readonly rows = input.required<readonly Row[]>();
  /** Где стоим и что дальше. Списки сервера листаются только вперёд, назад ведёт браузер. */
  readonly cursor = input<string>();
  readonly nextCursor = input<string | null>(null);
  readonly page = output<string | undefined>();

  protected readonly t = adminTexts;
  protected readonly columns = contentChildren<Column<Row>>(Column);
  protected readonly keys = computed(() => this.columns().map((column) => column.key()));
}
