import { z } from 'zod';
import { languageSchema } from './auth.js';

const instant = z.iso.datetime({ offset: true });
const reasonSchema = z.string().trim().min(1).max(300);

/** Снимок до 10 МБ. Сервер всё равно пересохраняет его меньшим. */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
/** До скольких точек по длинной стороне сжимаем снимок. */
export const PHOTO_SIDE = 2000;

export const documentTypeSchema = z.enum([
  'passport',
  'driver_license',
  'taxi_license',
  'vehicle_docs',
  'selfie',
  'vehicle_photo',
]);
export type DocumentType = z.infer<typeof documentTypeSchema>;
export const DOCUMENT_TYPES = documentTypeSchema.options;

/** DOC-3: у этих документов срок обязателен, у документов на машину по желанию. */
export const DATED_DOCUMENTS = [
  'passport',
  'driver_license',
  'taxi_license',
] as const satisfies DocumentType[];
/** DOC-4: относятся к машине. Сменил машину: нужны новые. */
export const VEHICLE_DOCUMENTS = [
  'vehicle_docs',
  'vehicle_photo',
] as const satisfies DocumentType[];

export const verificationStatusSchema = z.enum([
  'draft',
  'pending',
  'approved',
  'needs_photo',
  'rejected',
]);
export type VerificationStatus = z.infer<typeof verificationStatusSchema>;

const number = z.string().trim().min(1).max(30).optional();
/** POST /driver/documents. Поля формы рядом с файлом `file`. */
export const uploadDocumentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.enum(DATED_DOCUMENTS), number, expiresAt: z.iso.date() }),
  z.object({ type: z.literal('vehicle_docs'), number, expiresAt: z.iso.date().optional() }),
  z.object({ type: z.enum(['selfie', 'vehicle_photo']) }),
]);
export type UploadDocument = z.infer<typeof uploadDocumentSchema>;

/** На номерах одинаковые с виду буквы набирают и по-русски, и латиницей. */
const LATIN: Record<string, string> = {
  А: 'A',
  В: 'B',
  Е: 'E',
  К: 'K',
  М: 'M',
  Н: 'H',
  О: 'O',
  Р: 'P',
  С: 'C',
  Т: 'T',
  У: 'Y',
  Х: 'X',
};
export const plateSchema = z
  .string()
  .max(20)
  .transform((text) =>
    text
      .toUpperCase()
      .replace(/[\s-]/g, '')
      .replace(/[А-Я]/g, (letter) => LATIN[letter] ?? letter),
  )
  .pipe(z.string().regex(/^[A-Z0-9]{4,10}$/));

/** PUT /driver/vehicle */
export const vehicleSchema = z.object({
  plate: plateSchema,
  model: z.string().trim().min(1).max(40),
  color: z.string().trim().min(1).max(30),
});
export type VehicleInput = z.infer<typeof vehicleSchema>;

export const driverDocumentSchema = z.object({
  type: documentTypeSchema,
  /** null: снимка ещё нет. */
  id: z.uuid().nullable(),
  /** missing: снять. draft: снят, но не отправлен. expired: был принят, срок вышел. */
  status: z.enum(['missing', ...verificationStatusSchema.options, 'expired']),
  number: z.string().nullable(),
  expiresAt: z.iso.date().nullable(),
  /** Почему нужен новый снимок. */
  reason: z.string().nullable(),
  /** DOC-2: новый ещё на проверке, а прежний действует. */
  hasValid: z.boolean(),
});
export type DriverDocumentView = z.infer<typeof driverDocumentSchema>;

/** GET /driver/me */
export const driverViewSchema = z.object({
  status: verificationStatusSchema,
  /** Причина отказа или просьбы переснять. */
  reason: z.string().nullable(),
  /** Всегда все шесть, в одном порядке. */
  documents: z.array(driverDocumentSchema),
  vehicle: z.object({ plate: z.string(), model: z.string(), color: z.string() }).nullable(),
  hasQr: z.boolean(),
  blockedUntil: instant.nullable(),
  /** Что мешает брать поездки. null: ничего, вкладки открыты (DRV-1). */
  closedBy: z.enum(['DRIVER_NOT_APPROVED', 'DOCUMENT_EXPIRED', 'DRIVER_BLOCKED']).nullable(),
});
export type DriverView = z.infer<typeof driverViewSchema>;

/** GET /driver/group-notices. DRV-18: о группах этих маршрутов не пишем. */
export const groupNoticesSchema = z.object({ mutedRouteIds: z.array(z.uuid()) });
export type GroupNotices = z.infer<typeof groupNoticesSchema>;
/** PUT /driver/group-notices/{routeId} */
export const setGroupNoticeSchema = z.object({ isOn: z.boolean() });
export type SetGroupNotice = z.infer<typeof setGroupNoticeSchema>;

/**
 * POST /admin/drivers/{id}/decision. documents и plate: что модератор видел на экране.
 * Водитель успел прислать другое: DOCUMENTS_CHANGED, нужно посмотреть заново.
 */
const seen = { documents: z.array(z.uuid()).min(1).max(10), plate: z.string() };
export const driverDecisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve'), ...seen }),
  z.object({
    decision: z.literal('needs_photo'),
    ...seen,
    retake: z.array(z.object({ type: documentTypeSchema, reason: reasonSchema })).min(1),
  }),
  z.object({ decision: z.literal('reject'), ...seen, reason: reasonSchema }),
]);
export type DriverDecision = z.infer<typeof driverDecisionSchema>;

/**
 * GET /admin/drivers. waiting: модератору есть что решать, давние анкеты сверху.
 * low_rating: рейтинг ниже порога (REV-3).
 */
export const adminDriversQuerySchema = z.object({
  status: z.enum(['waiting', 'low_rating', ...verificationStatusSchema.options]).optional(),
  /** Имя, телефон или номер машины. */
  search: z.string().trim().max(50).optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AdminDriversQuery = z.infer<typeof adminDriversQuerySchema>;

/** Видят все сотрудники: здесь нет ни снимков, ни номеров, ни сроков документов. */
export const adminDriverCardSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  phone: z.string().nullable(),
  /** На нём водитель читает причину отказа. */
  language: languageSchema,
  status: verificationStatusSchema,
  reason: z.string().nullable(),
  vehicle: driverViewSchema.shape.vehicle,
  rating: z.number().nullable(),
  reviews: z.int(),
  tripsDone: z.int(),
  blockedUntil: instant.nullable(),
  closedBy: driverViewSchema.shape.closedBy,
  /** Модератору есть что решать. */
  isWaiting: z.boolean(),
});
export type AdminDriverCard = z.infer<typeof adminDriverCardSchema>;
export const adminDriversPageSchema = z.object({
  items: z.array(adminDriverCardSchema),
  nextCursor: z.uuid().nullable(),
});
export type AdminDriversPage = z.infer<typeof adminDriversPageSchema>;

export const adminDriverSchema = adminDriverCardSchema.extend({
  /** null: этой роли документы не показываем. */
  documents: z
    .array(
      driverDocumentSchema.extend({
        /** Снимок: GET /admin/files/{fileKey} */
        fileKey: z.string().nullable(),
        sentAt: instant.nullable(),
      }),
    )
    .nullable(),
});
export type AdminDriver = z.infer<typeof adminDriverSchema>;
