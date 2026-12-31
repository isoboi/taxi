import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { messages } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { SosAlert } from '../cases/sos-alert';
import { Action } from '../core/action';
import { Session } from '../core/session';
import { sectionsFor } from '../sections';

@Component({
  imports: [RouterLink, RouterLinkActive, RouterOutlet, SosAlert],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <aside>
      <strong class="name">{{ name }}</strong>
      <nav>
        @for (section of sections(); track section.path) {
          <a
            [routerLink]="'/' + section.path"
            routerLinkActive="active"
            [routerLinkActiveOptions]="{ exact: section.path === '' }"
            ariaCurrentWhenActive="page"
            >{{ section.title }}</a
          >
        }
      </nav>
      @if (session.staff(); as staff) {
        <div class="person">
          <strong>{{ staff.name }}</strong>
          <span>{{ t.roles[staff.role] }}</span>
          <a routerLink="/password" routerLinkActive="active">{{ t.changePassword }}</a>
          <button type="button" [disabled]="leaving.busy()" (click)="logout()">
            {{ t.logout }}
          </button>
          @if (leaving.error(); as text) {
            <p class="error" role="alert">{{ text }}</p>
          }
        </div>
      }
    </aside>
    <main>
      @if (session.canHelp()) {
        <app-sos-alert />
      }
      <router-outlet />
    </main>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: 248px 1fr;
      min-height: 100vh;
    }
    aside {
      position: sticky;
      top: 0;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      height: 100vh;
      padding: 24px 16px;
      overflow-y: auto;
      background: var(--header);
      color: var(--onHeader);
    }
    .name {
      padding: 0 12px 24px;
      font-size: 19px;
    }
    nav {
      flex: 1;
    }
    a,
    button {
      box-sizing: border-box;
      display: block;
      width: 100%;
      padding: 12px;
      border: 0;
      border-radius: 14px;
      background: none;
      color: inherit;
      font: inherit;
      text-align: left;
      text-decoration: none;
      cursor: pointer;
    }
    a:hover,
    button:hover,
    .active {
      background: var(--hill);
    }
    .active {
      font-weight: 600;
    }
    :focus-visible {
      outline-color: var(--accent);
    }
    .person {
      display: flex;
      flex-direction: column;

      > strong,
      > span {
        padding: 0 12px;
      }
      > span {
        margin-bottom: 8px;
        color: var(--onHeaderMuted);
        font-size: 14px;
      }
    }
    main {
      min-width: 0;
      padding: 32px;
    }
  `,
})
export class Shell {
  protected readonly session = inject(Session);
  protected readonly t = adminTexts;
  protected readonly name = messages.ru.app.name;
  protected readonly leaving = new Action();
  protected readonly sections = computed(() => {
    const staff = this.session.staff();
    return staff ? sectionsFor(staff.role) : [];
  });

  protected logout(): Promise<void> {
    return this.leaving.run(() => this.session.logout());
  }
}
