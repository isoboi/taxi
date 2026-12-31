import { z } from 'zod';

const instant = z.iso.datetime({ offset: true });

export const staffRoleSchema = z.enum(['dispatcher', 'moderator', 'admin']);
export type StaffRole = z.infer<typeof staffRoleSchema>;
export const STAFF_ROLES = staffRoleSchema.options;

/** STAFF-4 */
export const MIN_STAFF_PASSWORD = 10;
const newPasswordSchema = z.string().min(MIN_STAFF_PASSWORD).max(200);
const anyPasswordSchema = z.string().min(1).max(200);

/** POST /admin/auth/login */
export const staffLoginSchema = z.object({
  login: z.string().trim().toLowerCase().min(1).max(30),
  password: anyPasswordSchema,
});
export type StaffLogin = z.infer<typeof staffLoginSchema>;

/** POST /admin/auth/password */
export const staffPasswordSchema = z.object({
  password: anyPasswordSchema,
  newPassword: newPasswordSchema,
});
export type StaffPassword = z.infer<typeof staffPasswordSchema>;

/** POST /admin/auth/totp */
export const staffTotpSchema = z.object({ code: z.string().regex(/^\d{6}$/) });

/** POST /admin/auth/totp/setup */
export const totpSetupSchema = z.object({
  /** Для ввода руками, если камера не читает QR. */
  secret: z.string(),
  /** Из этого адреса админка рисует QR. */
  uri: z.string(),
});
export type TotpSetup = z.infer<typeof totpSetupSchema>;

export const staffSchema = z.object({
  id: z.uuid(),
  login: z.string(),
  name: z.string(),
  role: staffRoleSchema,
  isActive: z.boolean(),
  /** false: ещё ни разу не вошёл до конца или вход сбросили. */
  hasTotp: z.boolean(),
  createdAt: instant,
});
export type StaffView = z.infer<typeof staffSchema>;

/** Что осталось сделать, чтобы войти. null: вход открыт. */
export const staffStepSchema = z.enum(['password', 'totp_setup', 'totp']).nullable();
export type StaffStep = z.infer<typeof staffStepSchema>;

/** Ответ на каждый шаг входа и GET /admin/auth/me */
export const staffSessionSchema = z.object({
  staff: staffSchema,
  next: staffStepSchema,
  expiresAt: instant,
});
export type StaffSessionView = z.infer<typeof staffSessionSchema>;

const staffNameSchema = z.string().trim().min(1).max(50);
/** POST /admin/staff */
export const createStaffSchema = z.object({
  login: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,30}$/),
  name: staffNameSchema,
  role: staffRoleSchema,
});
export type CreateStaff = z.infer<typeof createStaffSchema>;

const staffReasonSchema = z.string().trim().min(1).max(300);
/** PATCH /admin/staff/{id} */
export const updateStaffSchema = z
  .object({
    name: staffNameSchema.optional(),
    role: staffRoleSchema.optional(),
    isActive: z.boolean().optional(),
    reason: staffReasonSchema.optional(),
  })
  .refine(({ name, role, isActive }) => [name, role, isActive].some((one) => one !== undefined))
  .refine(({ isActive, reason }) => isActive !== false || reason, { path: ['reason'] });
export type UpdateStaff = z.infer<typeof updateStaffSchema>;

/** POST /admin/staff/{id}/reset */
export const resetStaffSchema = z.object({ reason: staffReasonSchema });

/** Временный пароль сервер показывает один раз и открытым не хранит. */
export const staffAccessSchema = z.object({ staff: staffSchema, temporaryPassword: z.string() });
export type StaffAccess = z.infer<typeof staffAccessSchema>;

export const auditActionSchema = z.enum([
  'attention.release',
  'attention.take',
  'auth.login',
  'auth.locked',
  'auth.password',
  'city.create',
  'city.update',
  'commission.create',
  'complaint.release',
  'complaint.resolve',
  'complaint.take',
  'driver.approve',
  'driver.needs_photo',
  'driver.reject',
  'driver.reopen',
  'driver.unblock',
  'file.view',
  'ledger.correct',
  'no_show.remove',
  'place.create',
  'place.update',
  'question.answer',
  'request.create',
  'request.release',
  'route.create',
  'route.update',
  'sos.resolve',
  'staff.create',
  'staff.update',
  'staff.reset',
  'trip.assign',
  'trip.cancel',
  'user.delete',
]);
export type AuditAction = z.infer<typeof auditActionSchema>;

const limit = z.coerce.number().int().min(1).max(100).default(50);
/** GET /admin/audit. Новые сверху. */
export const auditQuerySchema = z.object({
  staffId: z.uuid().optional(),
  action: auditActionSchema.optional(),
  entity: z.string().max(30).optional(),
  entityId: z.string().max(60).optional(),
  from: instant.optional(),
  to: instant.optional(),
  cursor: z
    .string()
    .regex(/^\d{1,18}$/)
    .optional(),
  limit,
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export const auditEntrySchema = z.object({
  id: z.string(),
  staff: z.object({ id: z.uuid(), name: z.string() }),
  action: auditActionSchema,
  entity: z.string(),
  entityId: z.string(),
  before: z.unknown(),
  after: z.unknown(),
  reason: z.string().nullable(),
  createdAt: instant,
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;
export const auditPageSchema = z.object({
  items: z.array(auditEntrySchema),
  nextCursor: z.string().nullable(),
});
export type AuditPage = z.infer<typeof auditPageSchema>;
