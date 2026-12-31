import type { Routes } from '@angular/router';
import { adminTexts } from '@taxi/i18n/admin';
import { forRoles, signedIn, signedOut } from './core/session';
import { LoginPage } from './login/login-page';
import { SECTIONS } from './sections';
import { Shell } from './shell/shell';

const titled = (title: string) => `${title} · ${adminTexts.title}`;

export const routes: Routes = [
  {
    path: 'login',
    component: LoginPage,
    canActivate: [signedOut],
    title: titled(adminTexts.login.title),
  },
  {
    path: '',
    component: Shell,
    canActivate: [signedIn],
    children: [
      {
        path: 'password',
        loadComponent: () => import('./shell/password-page').then((file) => file.PasswordPage),
        title: titled(adminTexts.password.title),
      },
      ...SECTIONS.map(({ path, title, roles, load }) => ({
        path,
        // у сводки адрес пустой: без этого она подошла бы к любому
        pathMatch: 'full' as const,
        title: titled(title),
        loadComponent: load,
        canActivate: [forRoles(roles)],
      })),
    ],
  },
  { path: '**', redirectTo: '' },
];
