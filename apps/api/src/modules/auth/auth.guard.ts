import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { StaffRole } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import type { HttpRequest, HttpResponse } from '../../common/http.js';
import { SessionsService } from './sessions.service.js';
import { type AuthStaff, StaffSessionsService } from './staff-sessions.service.js';

const PUBLIC = 'auth:public';
const ROLES = 'auth:roles';
const BEFORE_TOTP = 'auth:before-totp';

/** Метод без входа. Без этой пометки вход нужен всегда: забыть проверку нельзя. */
export const Public = () => SetMetadata(PUBLIC, true);

/** Кому из сотрудников можно. Метод /admin без ролей закрыт для всех. */
export const Roles = (...roles: [StaffRole, ...StaffRole[]]) => SetMetadata(ROLES, roles);

/** Шаги самого входа: пароль уже верный, код ещё нет. */
export const BeforeTotp = () => SetMetadata(BEFORE_TOTP, true);

export interface AuthUser {
  id: string;
  sessionId: string;
}

type AuthRequest = HttpRequest & { user?: AuthUser; staff?: AuthStaff };

export const CurrentUser = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { user } = context.switchToHttp().getRequest<AuthRequest>();
  if (!user) throw new AppError('UNAUTHORIZED');
  return user;
});

export const CurrentStaff = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { staff } = context.switchToHttp().getRequest<AuthRequest>();
  if (!staff) throw new AppError('UNAUTHORIZED');
  return staff;
});

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionsService,
    private readonly staffSessions: StaffSessionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const isPublic = this.read<boolean>(PUBLIC, context) ?? false;
    // по адресу, а не по пометке: забытая пометка пустила бы в админку пассажира
    if (/^\/v1\/admin(\/|$)/i.test(request.route?.path ?? ''))
      return this.checkStaff(context, request, isPublic);
    if (isPublic) return true;

    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const claims = token ? await this.sessions.check(token) : null;
    if (!claims) throw new AppError('UNAUTHORIZED');
    request.user = { id: claims.userId, sessionId: claims.sessionId };
    return true;
  }

  private async checkStaff(
    context: ExecutionContext,
    request: AuthRequest,
    isPublic: boolean,
  ): Promise<boolean> {
    // телефоны и документы не должны остаться в памяти браузера на общем компьютере
    const response = context.switchToHttp().getResponse<HttpResponse>();
    response.setHeader('Cache-Control', 'private, no-store');
    if (!this.staffSessions.isFromAdmin(request)) throw new AppError('FORBIDDEN');
    if (isPublic) return true;

    const current = await this.staffSessions.check(request);
    if (!current) throw new AppError('UNAUTHORIZED');
    if (!this.read<boolean>(BEFORE_TOTP, context)) {
      if (current.next) throw new AppError('UNAUTHORIZED');
      if (!this.read<StaffRole[]>(ROLES, context)?.includes(current.staff.role))
        throw new AppError('FORBIDDEN');
    }
    request.staff = current;
    return true;
  }

  private read<Value>(key: string, context: ExecutionContext): Value | undefined {
    return this.reflector.getAllAndOverride<Value | undefined>(key, [
      context.getHandler(),
      context.getClass(),
    ]);
  }
}
