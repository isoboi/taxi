import { ApiFailure, useApi, useRepeatKey } from '@taxi/mobile';
import {
  type DocumentType,
  type DriverDocumentView,
  type DriverView,
  driverViewSchema,
  serviceDay,
  type VehicleInput,
} from '@taxi/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { photoForm } from './photo';

const KEY = ['driver'];
/** Ответ модератора приходит без события: уведомления появятся на этапе 4. */
const REFRESH_MS = 30_000;

export interface NewDocument {
  type: DocumentType;
  uri: string;
  number?: string;
  expiresAt?: string;
}

/** Анкета водителя и действия с ней. Что можно, решает сервер. */
export function useDriver() {
  const api = useApi();
  const client = useQueryClient();
  const repeatable = useRepeatKey();
  const view = useQuery({
    queryKey: KEY,
    queryFn: () => api.call(driverViewSchema, 'GET', '/driver/me'),
    refetchInterval: REFRESH_MS,
  });

  /** repeat: по нему узнаём тот же запрос. У формы с файлом содержимое не сравнить. */
  const act = async (method: string, path: string, body?: unknown, repeat: unknown = body) => {
    try {
      const next = await repeatable({ method, path, repeat }, (key) =>
        api.call(driverViewSchema, method, path, body, key),
      );
      // ответ, который собрали до нажатия, не должен прийти после него
      await client.cancelQueries({ queryKey: KEY });
      client.setQueryData(KEY, next);
    } catch (error) {
      // отказ значит, что на экране старое: например, модератор уже смотрит анкету
      if (!(error instanceof ApiFailure && error.code === 'OFFLINE'))
        void client.invalidateQueries({ queryKey: KEY });
      throw error;
    }
  };
  return {
    view,
    upload: (document: NewDocument) => {
      const { uri, ...fields } = document;
      return act('POST', '/driver/documents', photoForm(uri, fields), document);
    },
    setVehicle: (vehicle: VehicleInput) => act('PUT', '/driver/vehicle', vehicle),
    submit: () => act('POST', '/driver/submit'),
  };
}

/** DOC-5: пока анкету смотрят и после отказа менять нельзя. */
export const isEditable = ({ status }: DriverView) => status !== 'pending' && status !== 'rejected';

/** Снимок нужно сделать, прежде чем отправлять анкету. */
export function isLacking({ status, expiresAt }: DriverDocumentView): boolean {
  if (status === 'draft' || status === 'approved')
    // срок мог выйти, пока снимок ждал отправки
    return expiresAt !== null && expiresAt < serviceDay(new Date());
  return status !== 'pending';
}

const detailsSchema = z.object({
  fields: z.array(z.object({ path: z.string(), code: z.string() })),
});
/** Что именно сервер не принял в этом поле. */
export function fieldCode(error: unknown, path: string): string | undefined {
  if (!(error instanceof ApiFailure)) return undefined;
  const details = detailsSchema.safeParse(error.details);
  return details.data?.fields.find((field) => field.path === path)?.code;
}
