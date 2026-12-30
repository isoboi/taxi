import type { Driver, Prisma } from '../../generated/prisma/client.js';
import type { CommissionScope } from '../../generated/prisma/enums.js';

const DAY_MS = 24 * 60 * 60_000;
/** COM-2: чья ставка важнее. */
const ORDER = ['driver', 'new_drivers', 'route', 'general'] as const satisfies CommissionScope[];

/** Ставка водителя на маршруте сейчас. Внутри одного вида действует та, что началась позже. */
export async function commissionRate(
  tx: Prisma.TransactionClient,
  driver: Pick<Driver, 'id' | 'approvedAt'>,
  routeId: string,
  now: Date,
): Promise<number> {
  const rules = await tx.commissionRule.findMany({
    where: {
      startsAt: { lte: now },
      AND: [
        { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
        {
          OR: [
            { scope: 'general' },
            { scope: 'new_drivers' },
            { scope: 'route', routeId },
            { scope: 'driver', driverId: driver.id },
          ],
        },
      ],
    },
    orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
  });
  const worksFor = (now.getTime() - (driver.approvedAt ?? now).getTime()) / DAY_MS;
  const fits = rules.filter(
    ({ scope, newDriverDays }) => scope !== 'new_drivers' || worksFor < (newDriverDays ?? 0),
  );
  const rule = ORDER.flatMap((scope) => fits.find((one) => one.scope === scope) ?? [])[0];
  // молча взять 0% нельзя: это деньги
  if (!rule) throw new Error('Нет общей ставки комиссии');
  return rule.rate;
}
