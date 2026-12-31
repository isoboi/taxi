import { Inject, Injectable } from '@nestjs/common';
import type { StaffStep, StaffView } from '@taxi/shared';
import { Clock } from '../../common/clock.js';
import { ENV, type Env } from '../../common/env.js';
import type { HttpRequest, HttpResponse } from '../../common/http.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Staff } from '../../generated/prisma/client.js';
import { StaffSecrets } from './staff-secrets.js';

const COOKIE = 'taxi_staff';

export interface AuthStaff {
  sessionId: string;
  staff: Staff;
  /** Что осталось сделать. null: вошёл до конца. */
  next: StaffStep;
  expiresAt: Date;
}

export const toStaffView = (staff: Staff): StaffView => ({
  id: staff.id,
  login: staff.login,
  name: staff.name,
  role: staff.role,
  isActive: staff.isActive,
  hasTotp: staff.totpConfirmedAt !== null,
  createdAt: staff.createdAt.toISOString(),
});

export function nextStep(staff: Staff, verifiedAt: Date | null): StaffStep {
  if (staff.mustChangePassword) return 'password';
  if (!staff.totpConfirmedAt) return 'totp_setup';
  return verifiedAt ? null : 'totp';
}

@Injectable()
export class StaffSessionsService {
  private readonly adminOrigin: string;
  private readonly secure: string;

  constructor(
    @Inject(ENV) env: Env,
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly secrets: StaffSecrets,
  ) {
    this.adminOrigin = new URL(env.ADMIN_URL).origin;
    this.secure = env.API_URL.startsWith('https:') ? '; Secure' : '';
  }

  /** Каждый запрос сверяем с базой: выключение и смена роли действуют сразу. */
  async check(request: HttpRequest): Promise<AuthStaff | null> {
    const token = this.tokenOf(request);
    return token ? this.find({ tokenHash: this.secrets.hashToken(token) }) : null;
  }

  async find(which: Prisma.StaffSessionWhereInput): Promise<AuthStaff | null> {
    const session = await this.prisma.staffSession.findFirst({
      where: {
        ...which,
        revokedAt: null,
        expiresAt: { gt: this.clock.now() },
        staff: { isActive: true },
      },
      include: { staff: true },
    });
    if (!session) return null;
    const { id: sessionId, staff, verifiedAt, expiresAt } = session;
    return { sessionId, staff, next: nextStep(staff, verifiedAt), expiresAt };
  }

  /**
   * Cookie браузер приложит сам, даже если запрос отправил чужой сайт. Origin подделать со
   * страницы нельзя, и у любого изменения браузер его пишет.
   */
  isFromAdmin({ method, headers }: HttpRequest): boolean {
    if (headers.origin !== undefined) return headers.origin === this.adminOrigin;
    return method === 'GET' || method === 'HEAD';
  }

  tokenOf({ headers }: HttpRequest): string | undefined {
    return new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{43})(?:;|$)`).exec(headers.cookie ?? '')?.[1];
  }

  setCookie(response: HttpResponse, token: string, expiresAt: Date): void {
    this.cookie(response, token, `; Expires=${expiresAt.toUTCString()}`);
  }

  clearCookie(response: HttpResponse): void {
    this.cookie(response, '', '; Max-Age=0');
  }

  private cookie(response: HttpResponse, value: string, life: string): void {
    response.setHeader(
      'Set-Cookie',
      `${COOKIE}=${value}; Path=/v1/admin; HttpOnly; SameSite=Strict${this.secure}${life}`,
    );
  }
}
