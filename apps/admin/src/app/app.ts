import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { Router, RouterOutlet } from '@angular/router';
import { adminTexts } from '@taxi/i18n/admin';
import { Session } from './core/session';

@Component({
  selector: 'app-root',
  imports: [MatButton, RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (session.problem(); as problem) {
      <div class="problem">
        <p class="error" role="alert">{{ problem.text }}</p>
        <button matButton="outlined" (click)="retry(problem.url)">{{ t.retry }}</button>
      </div>
    }
    <router-outlet />
  `,
  styles: `
    .problem {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 16px;
      padding: 96px 32px;
    }
  `,
})
export class App {
  protected readonly session = inject(Session);
  private readonly router = inject(Router);
  protected readonly t = adminTexts;

  protected retry(url: string): void {
    void this.router.navigateByUrl(url);
  }
}
