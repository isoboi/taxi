import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { messages } from '@taxi/i18n';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>{{ name }}</h1>
    <router-outlet />
  `,
})
export class App {
  protected readonly name = messages.ru.app.name;
}
