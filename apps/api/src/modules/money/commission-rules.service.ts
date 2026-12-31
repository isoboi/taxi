import { Injectable } from '@nestjs/common';
import {
  addDays,
  atDushanbe,
  type CommissionRules,
  type CommissionRuleView,
  type CreateCommissionRule,
  serviceDay,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { CommissionRule, Prisma } from '../../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { changedRoutes, loadRules } from './commission.js';
import { staffNames } from './staff-names.js';

type Tx = Prisma.TransactionClient;
const kindOf = ({ scope, routeId, driverId }: CommissionRule) => `${scope} ${routeId} ${driverId}`;

/** Ставки комиссии: COM-1, COM-2, COM-9. */
@Injectable()
export class CommissionRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * COM-9: в коде, а не в настройках: иначе комиссию включили бы раньше, чем водителю есть чем
   * её заплатить. Меняет задача, которая подключит пополнение.
   */
  get isTopupConnected(): boolean {
    return false;
  }

  async list(): Promise<CommissionRules> {
    return {
      items: await this.views(this.prisma),
      earliestDay: await this.earliestDay(this.prisma),
      isTopupConnected: this.isTopupConnected,
    };
  }

  /** previous: ставка, которую новая заменит, для журнала действий. */
  async create(
    tx: Tx,
    input: CreateCommissionRule,
    staffId: string,
  ): Promise<{ view: CommissionRuleView; previous: number | null }> {
    if (input.rate > 0 && !this.isTopupConnected) throw invalid('rate', 'topup_required');
    if (input.startsOn < (await this.earliestDay(tx))) throw invalid('startsOn', 'too_early');
    const routeId = input.scope === 'route' ? input.routeId : null;
    const driverId = input.scope === 'driver' ? input.driverId : null;
    if (routeId && !(await tx.route.findUnique({ where: { id: routeId } })))
      throw new AppError('NOT_FOUND');
    if (driverId && !(await tx.driver.findUnique({ where: { id: driverId } })))
      throw new AppError('NOT_FOUND');
    const { scope, rate, startsOn } = input;
    const startsAt = atDushanbe(startsOn, 0);
    const [previous] = await loadRules(tx, {
      ...{ scope, routeId, driverId },
      startsAt: { lte: startsAt },
    });
    const rule = await tx.commissionRule.create({
      data: {
        ...{ scope, routeId, driverId, rate, startsAt },
        newDriverDays: input.scope === 'new_drivers' ? input.newDriverDays : null,
        createdById: staffId,
        createdAt: this.clock.now(),
      },
    });
    await this.announce(tx, rule);
    const view = (await this.views(tx)).find(({ id }) => id === rule.id);
    if (!view) throw new Error('Ставка не сохранилась');
    return { view, previous: previous?.rate ?? null };
  }

  /** COM-1: пишем только тем, у кого ставка правда станет другой. */
  private async announce(tx: Tx, rule: CommissionRule): Promise<void> {
    const [rules, routes, drivers] = await Promise.all([
      loadRules(tx),
      tx.route.findMany({ where: { isActive: true }, select: { id: true } }),
      tx.driver.findMany({
        where: { status: 'approved', user: { deletedAt: null } },
        include: { user: { select: { language: true } } },
      }),
    ]);
    const told = drivers.filter((one) => changedRoutes(rules, rule, one, routes).length > 0);
    await this.notifications.commissionChange(tx, rule.id, told);
  }

  private async earliestDay(tx: Tx): Promise<string> {
    const { commission_notice_days } = await this.settings.load(tx);
    return addDays(serviceDay(this.clock.now()), commission_notice_days);
  }

  private async views(tx: Tx): Promise<CommissionRuleView[]> {
    const now = this.clock.now();
    const rows = await tx.commissionRule.findMany({
      include: {
        route: { include: { fromCity: true, toCity: true } },
        driver: { include: { user: true } },
      },
      orderBy: [{ startsAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    });
    const staffOf = await staffNames(tx, rows);
    const names = (city: { nameRu: string; nameTg: string }) => ({
      ru: city.nameRu,
      tg: city.nameTg,
    });
    const seen = new Set<string>();
    return rows.map((row) => {
      const { id, scope, rate, route, driver, newDriverDays, startsAt, endsAt, createdAt } = row;
      const isPlanned = startsAt > now;
      // начнутся в один день: действовать будет только последняя
      const place = isPlanned ? `${kindOf(row)} ${startsAt.toISOString()}` : kindOf(row);
      const isLast = !seen.has(place);
      seen.add(place);
      const isOver = !isLast || (endsAt !== null && endsAt <= now);
      return {
        ...{ id, scope, rate, newDriverDays },
        route: route && { id: route.id, from: names(route.fromCity), to: names(route.toCity) },
        driver: driver && { id: driver.id, name: driver.user.name, phone: driver.user.phone },
        startsAt: startsAt.toISOString(),
        state: isOver ? 'past' : isPlanned ? 'planned' : 'current',
        staff: staffOf(row),
        createdAt: createdAt.toISOString(),
      };
    });
  }
}

const invalid = (path: string, code: string) =>
  new AppError('VALIDATION', { fields: [{ path, code }] });
