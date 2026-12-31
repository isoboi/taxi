import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';
import { appConfig } from './app/app.config';
import { reportError, startErrorReports } from './app/core/error-reports';

startErrorReports(document.querySelector<HTMLMetaElement>('meta[name="sentry-dsn"]')?.content);
bootstrapApplication(App, appConfig).catch(reportError);
