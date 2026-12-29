import { z } from 'zod';

export const ENV = Symbol('ENV');

const text = z.string();
const url = (protocol: RegExp) => z.url({ protocol });

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    DATABASE_URL: url(/^postgres(ql)?$/),
    REDIS_URL: url(/^rediss?$/),
    API_URL: url(/^https?$/),
    ADMIN_URL: url(/^https?$/),
    JWT_SECRET: text,
    STAFF_JWT_SECRET: text,
    FILES_KEY: text.refine((value) => Buffer.from(value, 'base64').length === 32, {
      error: 'нужно ровно 32 байта в base64',
    }),
    // относительный путь считается от apps/api
    FILES_DIR: text,
    OTP_PROVIDER: z.enum(['console', 'live']),
    SMS_PROVIDER: z.enum(['console', 'osonsms']),
    PUSH_PROVIDER: z.enum(['console', 'expo']),
    TELEGRAM_GATEWAY_TOKEN: text.optional(),
    SMS_API_URL: url(/^https?$/).optional(),
    SMS_API_KEY: text.optional(),
    SMS_LOGIN: text.optional(),
    SMS_SENDER: text.optional(),
    MAP_STYLE_URL: url(/^https?$/).optional(),
    SENTRY_DSN: url(/^https?$/).optional(),
  })
  .check((ctx) => {
    const env = ctx.value;
    const fail = (path: keyof typeof env, message: string) =>
      ctx.issues.push({ code: 'custom', path: [path], message, input: undefined });

    if (env.JWT_SECRET === env.STAFF_JWT_SECRET)
      fail('STAFF_JWT_SECRET', 'должен отличаться от JWT_SECRET');
    if (env.OTP_PROVIDER === 'live' && !env.TELEGRAM_GATEWAY_TOKEN)
      fail('TELEGRAM_GATEWAY_TOKEN', 'нужен при OTP_PROVIDER=live');
    if (env.SMS_PROVIDER !== 'console')
      for (const key of ['SMS_API_URL', 'SMS_API_KEY', 'SMS_LOGIN', 'SMS_SENDER'] as const)
        if (!env[key]) fail(key, 'нужен, если SMS_PROVIDER не console');

    if (env.NODE_ENV !== 'production') return;
    // console пишет коды входа в журнал: docs/03-architecture.md, раздел 8
    for (const key of ['OTP_PROVIDER', 'SMS_PROVIDER', 'PUSH_PROVIDER'] as const)
      if (env[key] === 'console') fail(key, 'console запрещён на боевом сервере');
    for (const key of ['JWT_SECRET', 'STAFF_JWT_SECRET'] as const)
      if (env[key].length < 32) fail(key, 'на боевом сервере не короче 32 знаков');
    if (Buffer.from(env.FILES_KEY, 'base64').toString().startsWith('dev-only'))
      fail('FILES_KEY', 'ключ из .env.example только для разработки');
  });

export type Env = z.infer<typeof schema>;

/** Сообщение перечисляет имена и причины, но не значения: там секреты. */
export function parseEnv(source: NodeJS.ProcessEnv): Env {
  // в .env пустая строка значит «не задано»
  const filled = Object.fromEntries(Object.entries(source).filter(([, value]) => value));
  const result = schema.safeParse(filled);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join('.');
    return `  ${name}: ${name in filled ? issue.message : 'не задана'}`;
  });
  throw new Error(
    `Сервер не запущен, проверь переменные окружения (образец в .env.example):\n${problems.join('\n')}`,
  );
}
