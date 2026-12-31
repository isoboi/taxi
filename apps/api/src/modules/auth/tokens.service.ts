import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import { Clock } from '../../common/clock.js';
import { ENV, type Env } from '../../common/env.js';

const ISSUER = 'taxi';
/** Токен сотрудника (T-102) подписан другим ключом и сюда не подойдёт. */
const AUDIENCE = 'user';
const LIVE_AUDIENCE = 'staff-live';
/** Пропуск берут прямо перед подключением. */
const LIVE_TTL_SEC = 60;

const claimsSchema = z.object({ sub: z.uuid(), sid: z.uuid() });
const refreshFormat = /^([0-9a-f-]{36})\.([\w-]{43})$/;

export interface AccessClaims {
  userId: string;
  sessionId: string;
}

@Injectable()
export class TokensService {
  private readonly accessKey: Uint8Array;
  private readonly secret: string;

  constructor(
    @Inject(ENV) env: Env,
    private readonly clock: Clock,
  ) {
    this.secret = env.JWT_SECRET;
    this.accessKey = new TextEncoder().encode(env.JWT_SECRET);
  }

  signAccess({ userId, sessionId }: AccessClaims, ttlMin: number): Promise<string> {
    const now = Math.floor(this.clock.now().getTime() / 1000);
    return new SignJWT({ sid: sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(userId)
      .setIssuedAt(now)
      .setExpirationTime(now + ttlMin * 60)
      .sign(this.accessKey);
  }

  async verifyAccess(token: string): Promise<AccessClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.accessKey, {
        algorithms: ['HS256'],
        issuer: ISSUER,
        audience: AUDIENCE,
        currentDate: this.clock.now(),
      });
      const { sub, sid } = claimsSchema.parse(payload);
      return { userId: sub, sessionId: sid };
    } catch {
      return null;
    }
  }

  /** Пропуск сотрудника в WebSocket. Для запросов он не подходит. */
  signLive(staffSessionId: string): Promise<string> {
    const now = Math.floor(this.clock.now().getTime() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setAudience(LIVE_AUDIENCE)
      .setSubject(staffSessionId)
      .setIssuedAt(now)
      .setExpirationTime(now + LIVE_TTL_SEC)
      .sign(this.accessKey);
  }

  async verifyLive(token: string): Promise<string | null> {
    try {
      const { payload } = await jwtVerify(token, this.accessKey, {
        algorithms: ['HS256'],
        issuer: ISSUER,
        audience: LIVE_AUDIENCE,
        currentDate: this.clock.now(),
      });
      return z.uuid().parse(payload.sub);
    } catch {
      return null;
    }
  }

  firstRefresh(sessionId: string): string {
    return `${sessionId}.${randomBytes(32).toString('base64url')}`;
  }

  /**
   * Следующий refresh вычисляется из прежнего ключом сервера. Если ответ потерялся, повтор
   * вернёт тот же токен, и хранить его открытым для этого не нужно.
   */
  nextRefresh(token: string): string {
    const [sessionId = ''] = token.split('.');
    return `${sessionId}.${this.hmac('refresh', token).toString('base64url')}`;
  }

  sessionIdOf(refresh: string): string | null {
    const sessionId = refreshFormat.exec(refresh)?.[1];
    return z.uuid().safeParse(sessionId).data ?? null;
  }

  hashRefresh(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /** Обычный хеш четырёх цифр подбирается мгновенно, поэтому нужен ключ сервера. */
  hashCode(otpId: string, code: string): string {
    return this.hmac('otp', `${otpId}:${code}`).toString('hex');
  }

  isSameHash(a: string, b: string): boolean {
    return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  }

  private hmac(purpose: string, value: string): Buffer {
    return createHmac('sha256', this.secret).update(`${purpose}:${value}`).digest();
  }
}
