import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '../../common/app-error.js';
import type { HttpRequest } from '../../common/http.js';
import { SessionsService } from './sessions.service.js';

const PUBLIC = 'auth:public';

/** Метод без входа. Без этой пометки вход нужен всегда: забыть проверку нельзя. */
export const Public = () => SetMetadata(PUBLIC, true);

export interface AuthUser {
  id: string;
  sessionId: string;
}

type AuthRequest = HttpRequest & { user?: AuthUser };

export const CurrentUser = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { user } = context.switchToHttp().getRequest<AuthRequest>();
  if (!user) throw new AppError('UNAUTHORIZED');
  return user;
});

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean | undefined>(PUBLIC, targets)) return true;

    const request = context.switchToHttp().getRequest<AuthRequest>();
    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const claims = token ? await this.sessions.check(token) : null;
    if (!claims) throw new AppError('UNAUTHORIZED');
    request.user = { id: claims.userId, sessionId: claims.sessionId };
    return true;
  }
}
