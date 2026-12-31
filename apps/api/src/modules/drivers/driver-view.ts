import {
  type AdminDriver,
  type AdminDriverCard,
  DATED_DOCUMENTS,
  DOCUMENT_TYPES,
  type DocumentType,
  type DriverDocumentView,
  type DriverView,
  serviceDay,
  VEHICLE_DOCUMENTS,
} from '@taxi/shared';
import type { DriverDocument, Prisma } from '../../generated/prisma/client.js';

export const driverInclude = {
  // DOC-2: последний присланный первым
  documents: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
  vehicles: { where: { isActive: true } },
  blocks: { where: { liftedAt: null }, orderBy: { endsAt: 'desc' } },
} satisfies Prisma.DriverInclude;
export type DriverRow = Prisma.DriverGetPayload<{ include: typeof driverInclude }>;

export const isVehicleType = (type: DocumentType) => VEHICLE_DOCUMENTS.some((one) => one === type);
const isDated = (type: DocumentType) => DATED_DOCUMENTS.some((one) => one === type);
const dayOf = (at: Date) => at.toISOString().slice(0, 10);

/** Срок включительно: в последний день документ ещё действует. */
const isExpiredOn = ({ expiresAt }: DriverDocument, day: string) =>
  expiresAt !== null && dayOf(expiresAt) < day;
const isExpired = (one: DriverDocument, now: Date) => isExpiredOn(one, serviceDay(now));

/** Документы, которые сейчас считаются. DOC-4: от прежней машины не подходят. */
function relevant(driver: DriverRow, type: DocumentType): DriverDocument[] {
  const vehicleId = driver.vehicles[0]?.id ?? null;
  return driver.documents.filter(
    (one) =>
      one.type === type &&
      (!isVehicleType(type) || one.vehicleId === null || one.vehicleId === vehicleId),
  );
}

export const latest = (driver: DriverRow, type: DocumentType) => relevant(driver, type)[0];
/** То, что видит модератор: последний снимок каждого вида. */
export const latestAll = (driver: DriverRow) =>
  DOCUMENT_TYPES.flatMap((type) => latest(driver, type) ?? []);

/** Есть ли модератору что решать: вся анкета или новый снимок одобренного (DOC-2). */
export const isWaiting = (driver: DriverRow) =>
  driver.status === 'pending' ||
  (driver.status === 'approved' && latestAll(driver).some(({ status }) => status === 'pending'));

const hasValidOn = (driver: DriverRow, type: DocumentType, day: string) =>
  relevant(driver, type).some((one) => one.status === 'approved' && !isExpiredOn(one, day));
const hasValid = (driver: DriverRow, type: DocumentType, now: Date) =>
  hasValidOn(driver, type, serviceDay(now));
/** DOC-7: документы ещё действуют в день поездки. */
export const isValidOn = (driver: DriverRow, day: string) =>
  DOCUMENT_TYPES.every((type) => hasValidOn(driver, type, day));

/** DOC-1: документ был принят, но к этому дню его срок выйдет. Сменил машину: это DOC-4, не срок. */
export const isExpiredBy = (driver: DriverRow, day: string) =>
  DOCUMENT_TYPES.some(
    (type) =>
      !hasValidOn(driver, type, day) &&
      relevant(driver, type).some(({ status }) => status === 'approved'),
  );

/** Можно ли с этим снимком идти на проверку. null: можно. */
export function problemOf(driver: DriverRow, type: DocumentType, now: Date): string | null {
  const one = latest(driver, type);
  if (!one) return 'missing';
  if (one.status === 'needs_photo' || one.status === 'rejected') return one.status;
  if (isExpired(one, now)) return 'expired';
  return isDated(type) && !one.expiresAt ? 'missing' : null;
}

const activeBlock = (driver: DriverRow, now: Date) =>
  driver.blocks.find(({ startsAt, endsAt }) => startsAt <= now && endsAt > now);

/** DRV-1, DOC-1, CANC-8: что мешает брать новые поездки. */
export function closedBy(driver: DriverRow, now: Date): DriverView['closedBy'] {
  if (driver.status !== 'approved') return 'DRIVER_NOT_APPROVED';
  if (!DOCUMENT_TYPES.every((type) => hasValid(driver, type, now))) return 'DOCUMENT_EXPIRED';
  return activeBlock(driver, now) ? 'DRIVER_BLOCKED' : null;
}

export const blockedUntil = (driver: DriverRow, now: Date) =>
  activeBlock(driver, now)?.endsAt.toISOString() ?? null;

function toDocument(driver: DriverRow, type: DocumentType, now: Date): DriverDocumentView {
  const one = latest(driver, type);
  return {
    type,
    id: one?.id ?? null,
    status: !one
      ? 'missing'
      : one.status === 'approved' && isExpired(one, now)
        ? 'expired'
        : one.status,
    number: one?.number ?? null,
    expiresAt: one?.expiresAt ? dayOf(one.expiresAt) : null,
    reason: one?.reason ?? null,
    hasValid: hasValid(driver, type, now),
  };
}

/** Только для самого водителя: здесь номера документов и причины. */
export function toDriverView(driver: DriverRow, now: Date): DriverView {
  const [vehicle] = driver.vehicles;
  return {
    status: driver.status,
    reason: driver.statusReason,
    documents: DOCUMENT_TYPES.map((type) => toDocument(driver, type, now)),
    vehicle: vehicle ? { plate: vehicle.plate, model: vehicle.model, color: vehicle.color } : null,
    hasQr: driver.qrFileKey !== null,
    blockedUntil: blockedUntil(driver, now),
    closedBy: closedBy(driver, now),
  };
}

export const adminInclude = { ...driverInclude, user: true } satisfies Prisma.DriverInclude;
export type AdminDriverRow = Prisma.DriverGetPayload<{ include: typeof adminInclude }>;

/** Для всех сотрудников: без снимков, номеров и сроков документов. */
export function toAdminCard(driver: AdminDriverRow, now: Date): AdminDriverCard {
  const { status, reason, vehicle, blockedUntil, closedBy } = toDriverView(driver, now);
  return {
    id: driver.id,
    name: driver.user.name,
    phone: driver.user.phone,
    language: driver.user.language,
    status,
    reason,
    vehicle,
    rating: driver.rating?.toNumber() ?? null,
    reviews: driver.reviews,
    tripsDone: driver.tripsDone,
    blockedUntil,
    closedBy,
    isWaiting: isWaiting(driver),
  };
}

export function toAdminDriver(
  driver: AdminDriverRow,
  now: Date,
  withDocuments: boolean,
): AdminDriver {
  const documents = DOCUMENT_TYPES.map((type) => {
    const one = latest(driver, type);
    return {
      ...toDocument(driver, type, now),
      fileKey: one?.fileKey ?? null,
      sentAt: one?.createdAt.toISOString() ?? null,
    };
  });
  return { ...toAdminCard(driver, now), documents: withDocuments ? documents : null };
}

/** Человек открыл приложение водителя впервые: анкеты в базе ещё нет. */
export const emptyDriverView = (): DriverView => ({
  status: 'draft',
  reason: null,
  documents: DOCUMENT_TYPES.map((type) => ({
    type,
    id: null,
    status: 'missing',
    number: null,
    expiresAt: null,
    reason: null,
    hasValid: false,
  })),
  vehicle: null,
  hasQr: false,
  blockedUntil: null,
  closedBy: 'DRIVER_NOT_APPROVED',
});
