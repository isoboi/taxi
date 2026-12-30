import type { Routes } from '@angular/router';
import { adminTexts } from '@taxi/i18n/admin';
import { forRoles, signedIn, signedOut } from './core/session';
import { LoginPage } from './login/login-page';
import { SECTIONS } from './sections';
import { Home, toFirstSection } from './shell/home';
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
        path: '',
        pathMatch: 'full',
        component: Home,
        canActivate: [toFirstSection],
        title: adminTexts.title,
      },
      {
        path: 'password',
        loadComponent: () => import('./shell/password-page').then((file) => file.PasswordPage),
        title: titled(adminTexts.password.title),
      },
      ...SECTIONS.map(({ path, title, roles, load }) => ({
        path,
        title: titled(title),
        loadComponent: load,
        canActivate: [forRoles(roles)],
      })),
    ],
  },
  { path: '**', redirectTo: '' },
];
