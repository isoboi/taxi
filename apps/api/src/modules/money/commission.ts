import type { CommissionRule, Driver, Prisma } from '../../generated/prisma/client.js';
import type { CommissionScope } from '../../generated/prisma/enums.js';

type Tx = Prisma.TransactionClient;
type Payer = Pick<Driver, 'id' | 'approvedAt'>;

const DAY_MS = 24 * 60 * 60_000;
/** COM-2: чья ставка важнее. */
const ORDER = ['driver', 'new_drivers', 'route', 'general'] as const satisfies CommissionScope[];

/** Поздние первыми: внутри одного вида новая ставка заменяет прежнюю. */
export const loadRules = (tx: Tx, where: Prisma.CommissionRuleWhereInput = {}) =>
  tx.commissionRule.findMany({
    where,
    orderBy: [{ startsAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
  });

/** rules как из loadRules. null: ни одна ставка не подходит. */
export function rateOn(
  rules: CommissionRule[],
  driver: Payer,
  routeId: string,
  at: Date,
): number | null {
  const worksFor = (at.getTime() - (driver.approvedAt ?? at).getTime()) / DAY_MS;
  const fits = rules.filter(
    (rule) =>
      rule.startsAt <= at &&
      (rule.scope !== 'route' || rule.routeId === routeId) &&
      (rule.scope !== 'driver' || rule.driverId === driver.id),
  );
  for (const scope of ORDER) {
    // сначала последняя, потом подходит ли она: заменённая не оживает
    const rule = fits.find((one) => one.scope === scope);
    if (!rule || (rule.endsAt && rule.endsAt <= at)) continue;
    if (scope === 'new_drivers' && worksFor >= (rule.newDriverDays ?? 0)) continue;
    return rule.rate;
  }
  return null;
}

/** Ставка водителя на маршруте сейчас. */
export async function commissionRate(
  tx: Tx,
  driver: Payer,
  routeId: string,
  now: Date,
): Promise<number> {
  const rules = await loadRules(tx, {
    startsAt: { lte: now },
    OR: [
      { scope: { in: ['general', 'new_drivers'] } },
      { scope: 'route', routeId },
      { scope: 'driver', driverId: driver.id },
    ],
  });
  const rate = rateOn(rules, driver, routeId, now);
  // молча взять 0% нельзя: это деньги
  if (rate === null) throw new Error('Нет общей ставки комиссии');
  return rate;
}

/** На каких маршрутах ставка водителя станет другой, когда начнёт действовать rule. */
export function changedRoutes<Route extends { id: string }>(
  rules: CommissionRule[],
  rule: CommissionRule,
  driver: Payer,
  routes: Route[],
): Route[] {
  const before = rules.filter(({ id }) => id !== rule.id);
  return routes.filter(
    ({ id }) =>
      rateOn(rules, driver, id, rule.startsAt) !== rateOn(before, driver, id, rule.startsAt),
  );
}
