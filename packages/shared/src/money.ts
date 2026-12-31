import { z } from 'zod';
import { driverContactSchema } from './questions.js';

const instant = z.iso.datetime({ offset: true });
const id = z.uuid().toLowerCase();
const cityName = z.object({ ru: z.string(), tg: z.string() });
const staffName = z.object({ id: z.uuid(), name: z.string() });

export const commissionScopeSchema = z.enum(['general', 'route', 'new_drivers', 'driver']);
export type CommissionScope = z.infer<typeof commissionScopeSchema>;

/** В сотых долях процента: 800 это 8%. */
const rate = z.int().min(0).max(10_000);
const terms = {
  rate,
  /** COM-1: день, с начала которого действует ставка. */
  startsOn: z.iso.date(),
};
/** POST /admin/commission-rules. Заменяет прежнюю ставку того же вида. */
export const createCommissionRuleSchema = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('general'), ...terms }),
  z.object({ scope: z.literal('route'), routeId: id, ...terms }),
  z.object({
    scope: z.literal('new_drivers'),
    /** Сколько дней после одобрения водитель считается новым. */
    newDriverDays: z.int().min(1).max(3650),
    ...terms,
  }),
  z.object({ scope: z.literal('driver'), driverId: id, ...terms }),
]);
export type CreateCommissionRule = z.infer<typeof createCommissionRuleSchema>;

export const commissionRuleSchema = z.object({
  id: z.uuid(),
  scope: commissionScopeSchema,
  rate: z.int(),
  route: z.object({ id: z.uuid(), from: cityName, to: cityName }).nullable(),
  driver: driverContactSchema.nullable(),
  newDriverDays: z.int().nullable(),
  startsAt: instant,
  /** past: её заменила другая. */
  state: z.enum(['planned', 'current', 'past']),
  staff: staffName.nullable(),
  createdAt: instant,
});
export type CommissionRuleView = z.infer<typeof commissionRuleSchema>;

/** GET /admin/commission-rules. Поздние сверху. */
export const commissionRulesSchema = z.object({
  items: z.array(commissionRuleSchema),
  /** Раньше этого дня новую ставку начать нельзя (COM-1). */
  earliestDay: z.iso.date(),
  /** COM-9: false: сохранить можно только 0%. */
  isTopupConnected: z.boolean(),
});
export type CommissionRules = z.infer<typeof commissionRulesSchema>;

export const ledgerTypeSchema = z.enum(['topup', 'commission', 'correction']);
const cursor = id.optional();
const limit = z.coerce.number().int().min(1).max(100).default(50);

/** GET /admin/ledger. Новые сверху. */
export const ledgerQuerySchema = z.object({
  driverId: id.optional(),
  type: ledgerTypeSchema.optional(),
  cursor,
  limit,
});
export type LedgerQuery = z.infer<typeof ledgerQuerySchema>;

/** Дирамы: пришло со знаком плюс, списали со знаком минус. */
const entry = {
  id: z.uuid(),
  type: ledgerTypeSchema,
  amount: z.int(),
  tripId: z.uuid().nullable(),
  createdAt: instant,
};
export const ledgerEntrySchema = z.object({
  ...entry,
  driver: driverContactSchema,
  comment: z.string().nullable(),
  staff: staffName.nullable(),
});
export type LedgerEntryView = z.infer<typeof ledgerEntrySchema>;
export const ledgerPageSchema = z.object({
  items: z.array(ledgerEntrySchema),
  /** Остаток водителя, если смотрим одного. */
  balance: z.int().nullable(),
  nextCursor: z.uuid().nullable(),
});
export type LedgerPage = z.infer<typeof ledgerPageSchema>;

/** POST /admin/ledger/correction */
export const ledgerCorrectionSchema = z.object({
  driverId: id,
  amount: z
    .int()
    .min(-10_000_000)
    .max(10_000_000)
    .refine((amount) => amount !== 0),
  comment: z.string().trim().min(1).max(300),
});
export type LedgerCorrection = z.infer<typeof ledgerCorrectionSchema>;

/** GET /driver/balance */
export const balanceQuerySchema = z.object({ cursor, limit });
export type BalanceQuery = z.infer<typeof balanceQuerySchema>;
export const driverBalanceSchema = z.discriminatedUnion('enabled', [
  /** COM-6: ставка 0%, раздел скрыт. */
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    balance: z.int(),
    items: z.array(z.object(entry)),
    nextCursor: z.uuid().nullable(),
  }),
]);
export type DriverBalance = z.infer<typeof driverBalanceSchema>;
