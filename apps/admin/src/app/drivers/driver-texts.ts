import { type Language, messages } from '@taxi/i18n';
import { decisionReasons } from '@taxi/i18n/admin';
import {
  type AdminDriver,
  type AdminDriverCard,
  type DocumentType,
  serviceDay,
} from '@taxi/shared';
import type { Phrase } from '../ui/phrases';

/** Названия те же, что водитель видит в приложении: по телефону говорят об одном и том же. */
export const documentName = (type: DocumentType): string => messages.ru.documents[type];

/** «2031-01-05» → «05.01.2031» */
export const dayText = (day: string): string => day.split('-').reverse().join('.');

const moment = new Intl.DateTimeFormat('ru', {
  timeZone: 'Asia/Dushanbe',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
export const momentText = (at: string): string => moment.format(new Date(at));

/** DOC-3: последний день ещё действует. */
export const isExpired = (day: string | null, now = new Date()): boolean =>
  day !== null && day < serviceDay(now);

export function phrases(kind: 'retake' | 'reject', language: Language): Phrase[] {
  const labels: Record<string, string> = decisionReasons.ru[kind];
  const texts: Record<string, string> = decisionReasons[language][kind];
  return Object.entries(labels).map(([key, label]) => ({ label, text: texts[key] ?? label }));
}

export type AdminDocument = NonNullable<AdminDriver['documents']>[number];

/** Новые снимки, на которые нужно ответить. */
export const waitingDocuments = ({ documents }: AdminDriver): AdminDocument[] =>
  (documents ?? []).filter(({ status }) => status === 'pending');

/** Что переснять можно попросить. У одобренного принятые раньше документы так не отобрать. */
export const retakable = (driver: AdminDriver): AdminDocument[] =>
  driver.status === 'approved'
    ? waitingDocuments(driver)
    : (driver.documents ?? []).filter(({ id }) => id !== null);

export type Check = 'face' | 'plate' | 'dates';
/** Галочки только о том, что прислали сейчас: ради одной лицензии селфи не сверяют. */
export function checksFor(driver: AdminDriver): Check[] {
  const waiting = waitingDocuments(driver);
  const has = (...types: DocumentType[]) => waiting.some(({ type }) => types.includes(type));
  return [
    ...(has('passport', 'driver_license', 'selfie') ? (['face'] as const) : []),
    // DOC-4: машину могли исправить и без новых снимков
    ...(driver.status === 'pending' || has('vehicle_docs', 'vehicle_photo')
      ? (['plate'] as const)
      : []),
    ...(waiting.some(({ expiresAt }) => expiresAt) ? (['dates'] as const) : []),
  ];
}

export const carText = ({ vehicle }: AdminDriverCard): string | null =>
  vehicle && `${vehicle.plate} · ${vehicle.model}, ${vehicle.color}`;
