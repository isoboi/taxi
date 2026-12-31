// Что можно отправить в Sentry: docs/12-testing-security.md, разделы 4 и 6.

/**
 * Прячет телефоны и пароли в адресах перед записью в журнал.
 * Это запасная защита: текст ошибки библиотеки может содержать данные запроса.
 */
export function redact(text: string): string {
  return text
    .replace(/(?<![\w-])\+?\d{9,15}(?![\w-])/g, (phone) => `***${phone.slice(-2)}`)
    .replace(/(\w+:\/\/[^\s:/@]*):[^\s@]+@/g, '$1:***@');
}

const MAX_TEXT = 300;
/** Ошибки базы пересказывают запрос вместе с именами и телефонами. */
const DATABASE_ERROR = /^(Prisma|DriverAdapter|Database)/;

function cleanText(type: string | undefined, text: string): string {
  if (type && DATABASE_ERROR.test(type)) return 'Текст скрыт, он в журнале сервера';
  // в кавычках библиотеки цитируют присланное, бывает с кавычками внутри: отрезаем всё после первой.
  // Zod называет в них только поля и варианты
  const quoted = type === 'ZodError' ? text : text.replace(/"[\s\S]*/, '"…"');
  return redact(quoted)
    .replace(/-?\d{1,3}\.\d{4,}/g, '***') // координаты
    .replace(/(https?:\/\/[^\s?#]*)[?#]\S*/g, '$1') // в адресе бывают телефон, код и токен
    .slice(0, MAX_TEXT);
}

interface Frame {
  filename?: string;
  function?: string;
  module?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
}

/** Часть события Sentry, которую мы читаем. Сам пакет Sentry здесь не нужен. */
interface ReportEvent {
  event_id?: string;
  timestamp?: number;
  platform?: string;
  level?: string;
  environment?: string;
  tags?: object;
  exception?: {
    values?: {
      type?: string;
      value?: string;
      mechanism?: { type: string; handled?: boolean };
      stacktrace?: { frames?: Frame[] };
    }[];
  };
}

/**
 * Собирает событие заново из разрешённых полей. Новое поле в новой версии Sentry
 * само наружу не попадёт, в отличие от списка запрещённых.
 */
export function cleanReport<Event extends ReportEvent>(event: Event) {
  const { event_id, timestamp, platform, exception } = event;
  return {
    event_id,
    timestamp,
    platform,
    tags: event.tags as Event['tags'],
    level: event.level as Event['level'],
    environment: event.environment,
    exception: {
      values: (exception?.values ?? []).map(({ type, value, mechanism, stacktrace }) => ({
        type,
        value: cleanText(type, value ?? ''),
        mechanism: mechanism && { type: mechanism.type, handled: mechanism.handled },
        stacktrace: {
          frames: (stacktrace?.frames ?? []).map((frame) => ({
            filename: frame.filename?.replace(/[?#].*/, ''),
            function: frame.function,
            module: frame.module,
            lineno: frame.lineno,
            colno: frame.colno,
            in_app: frame.in_app,
          })),
        },
      })),
    },
  };
}
