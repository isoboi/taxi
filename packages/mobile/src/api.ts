import {
  apiErrorSchema,
  type ErrorCode,
  type Profile,
  profileSchema,
  type Tokens,
  tokensSchema,
  type VerifyCodeResult,
} from '@taxi/shared';
import * as SecureStore from 'expo-secure-store';
import { z } from 'zod';

const TIMEOUT_MS = 15_000;
/** Снимок по слабой связи уходит долго. */
const UPLOAD_TIMEOUT_MS = 60_000;
const KEY = 'session';
/** Вышли без сети: сервер ещё не знает и шлёт сюда уведомления. */
const LEFT_KEY = 'left-session';
const savedSchema = tokensSchema.extend({ user: profileSchema });
type Saved = z.infer<typeof savedSchema>;

/** OFFLINE: сервер не ответил, и мы не знаем, выполнил ли он запрос. */
export class ApiFailure extends Error {
  override readonly name = 'ApiFailure';

  constructor(
    readonly code: ErrorCode | 'OFFLINE',
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export type SessionState =
  { status: 'loading' } | { status: 'guest' } | { status: 'user'; user: Profile };

interface ApiOptions {
  url: string;
  app: 'passenger' | 'driver';
  version: string;
}

/** Запросы к серверу и вход. Токен отдаёт только связи для событий. */
export class Api {
  private saved: Saved | null = null;
  private state: SessionState = { status: 'loading' };
  private refreshing: Promise<void> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(readonly options: ApiOptions) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly getState = () => this.state;

  /** Вход с прошлого раза. Память повреждена: просим войти заново. */
  async load(): Promise<void> {
    try {
      const text = await SecureStore.getItemAsync(KEY);
      this.set(text ? savedSchema.parse(JSON.parse(text)) : null);
    } catch {
      this.set(null);
    }
    void this.finishSignOut();
  }

  async signIn({ access, refresh, user }: VerifyCodeResult): Promise<void> {
    await this.save({ access, refresh, user });
  }

  async setUser(user: Profile): Promise<void> {
    if (this.saved?.user.id === user.id) await this.save({ ...this.saved, user });
  }

  /** На телефоне выходим сразу, даже без сети. */
  async signOut(): Promise<void> {
    const refresh = this.saved?.refresh;
    await this.save(null);
    if (!refresh) return;
    await SecureStore.setItemAsync(LEFT_KEY, refresh).catch(() => undefined);
    await this.finishSignOut();
  }

  /** Сети не было: повторим при следующем запуске. */
  private async finishSignOut(): Promise<void> {
    try {
      const refresh = await SecureStore.getItemAsync(LEFT_KEY);
      if (!refresh) return;
      await this.send('POST', '/auth/logout', { refresh });
      await SecureStore.deleteItemAsync(LEFT_KEY);
    } catch {
      // останется до следующего раза
    }
  }

  /** Без входа. */
  async open<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown): Promise<T> {
    return schema.parse(await this.send(method, path, body));
  }

  /**
   * От имени вошедшего. Короткий вход истёк: продлеваем и повторяем один раз.
   * key: повтор с тем же ключом вернёт прежний ответ, а не займёт место второй раз.
   */
  async call<T>(
    schema: z.ZodType<T>,
    method: string,
    path: string,
    body?: unknown,
    key?: string,
  ): Promise<T> {
    const access = this.saved?.access;
    try {
      return schema.parse(await this.send(method, path, body, access, key));
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
      // пока ждали ответ, вход мог продлить другой запрос
      if (this.saved?.access === access) await this.refresh();
      return schema.parse(await this.send(method, path, body, this.saved?.access, key));
    }
  }

  /** Вход для WebSocket. stale: этот сервер уже не принял, нужен новый. */
  async access(stale?: string): Promise<string> {
    if (stale !== undefined && this.saved?.access === stale) await this.refresh();
    if (!this.saved) throw new ApiFailure('UNAUTHORIZED');
    return this.saved.access;
  }

  /** Токен одноразовый: два продления сразу сервер примет за кражу и закроет все входы. */
  private refresh(): Promise<void> {
    this.refreshing ??= this.renew().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async renew(): Promise<void> {
    const old = this.saved?.refresh;
    if (!old) throw new ApiFailure('UNAUTHORIZED');
    let tokens: Tokens;
    try {
      tokens = await this.open(tokensSchema, 'POST', '/auth/refresh', { refresh: old });
    } catch (error) {
      // нет сети это не выход: вход остаётся на телефоне
      if (isUnauthorized(error) && this.saved?.refresh === old) await this.save(null);
      throw error;
    }
    // человек вышел, пока ждали ответ
    if (this.saved?.refresh !== old) throw new ApiFailure('UNAUTHORIZED');
    await this.save({ ...this.saved, ...tokens });
  }

  private async save(saved: Saved | null): Promise<void> {
    this.set(saved);
    if (saved) await SecureStore.setItemAsync(KEY, JSON.stringify(saved));
    else await SecureStore.deleteItemAsync(KEY);
  }

  private set(saved: Saved | null): void {
    this.saved = saved;
    this.state = saved ? { status: 'user', user: saved.user } : { status: 'guest' };
    for (const listener of this.listeners) listener();
  }

  private async send(
    method: string,
    path: string,
    body?: unknown,
    access?: string,
    key?: string,
  ): Promise<unknown> {
    const { url, app, version } = this.options;
    // тип формы с файлом ставит fetch: в нём граница между полями
    const isForm = body instanceof FormData;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), isForm ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS);
    let ok: boolean;
    let text: string;
    try {
      const response = await fetch(`${url}/v1${path}`, {
        method,
        signal: abort.signal,
        headers: {
          'X-App': app,
          'X-App-Version': version,
          ...(body !== undefined && !isForm && { 'Content-Type': 'application/json' }),
          ...(access && { Authorization: `Bearer ${access}` }),
          ...(key && { 'Idempotency-Key': key }),
        },
        ...(body !== undefined && { body: isForm ? body : JSON.stringify(body) }),
      });
      ok = response.ok;
      text = await response.text();
    } catch {
      throw new ApiFailure('OFFLINE');
    } finally {
      clearTimeout(timer);
    }
    const json = parse(text);
    if (ok) return json;
    const error = apiErrorSchema.safeParse(json);
    if (!error.success) throw new ApiFailure('INTERNAL');
    throw new ApiFailure(error.data.code, error.data.details);
  }
}

const isUnauthorized = (error: unknown) =>
  error instanceof ApiFailure && error.code === 'UNAUTHORIZED';

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
