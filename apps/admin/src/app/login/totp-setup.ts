import { ChangeDetectionStrategy, Component, inject, output, resource } from '@angular/core';
import { adminTexts } from '@taxi/i18n/admin';
import { type StaffSessionView, totpSetupSchema } from '@taxi/shared';
import { Api } from '../core/api';
import { Load } from '../ui/load';
import { Qr } from './qr';
import { TotpForm } from './totp-form';

@Component({
  selector: 'app-totp-setup',
  imports: [Load, Qr, TotpForm],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-load [source]="setup">
      @if (setup.hasValue()) {
        <ol>
          <li>{{ t.setupInstall }}</li>
          <li>
            {{ t.setupScan }}
            <app-qr [text]="setup.value().uri" [label]="t.qr" />
            <p class="muted">
              {{ t.setupManual }}<br /><code>{{ grouped(setup.value().secret) }}</code>
            </p>
          </li>
          <li>{{ t.setupEnter }}</li>
        </ol>
        <app-totp-form (done)="done.emit($event)" />
      }
    </app-load>
  `,
  styles: `
    ol {
      margin: 0 0 16px;
      padding-left: 20px;
    }
    li {
      margin-bottom: 12px;
    }
    code {
      color: var(--text);
      font-size: 16px;
    }
    app-qr {
      display: block;
      margin-top: 12px;
    }
  `,
})
export class TotpSetup {
  private readonly api = inject(Api);
  readonly done = output<StaffSessionView>();
  protected readonly t = adminTexts.totp;
  protected readonly setup = resource({
    loader: () => this.api.call('POST', '/auth/totp/setup', { body: {}, result: totpSetupSchema }),
  });

  protected grouped(secret: string): string {
    return secret.replace(/(.{4})(?=.)/g, '$1 ');
  }
}
