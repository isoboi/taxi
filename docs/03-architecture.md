# Архитектура

Один сервер с чёткими модулями, два мобильных приложения и админка. Микросервисов нет: для этого объёма они только замедлят работу.

## 1. Стек и версии

Проверено по npm 25 декабря 2026. Версии фиксируем точно, без `^`.

| Что | Версия | Замечание |
|---|---|---|
| Node.js | 24 LTS, не ниже 24.15 | Нужна для Angular 22 |
| pnpm | 12 | workspaces |
| Turborepo | 2 | сборка и кеш |
| TypeScript | **6.0.x** | Не 7: Angular 22 принимает только 6.0 |
| NestJS | 12 | Пакеты в формате ESM, весь код на ESM |
| Prisma | **7.10.1** | Не 8, см. [04-database.md](04-database.md) |
| PostgreSQL | 17 | |
| Redis | 8 | |
| Zod | 4 | Схемы запросов |
| Socket.IO | 4 | через `@nestjs/websockets` |
| Sentry | `@sentry/node`, `@sentry/angular` 11 | только ошибки, без личных данных |
| sharp | 0.35 | проверка и пересохранение снимков документов |
| expo-camera, expo-image-picker, expo-image-manipulator, expo-file-system | 58 | съёмка документов водителя, сжатие и удаление снимков |
| Expo SDK | 58 | React Native 0.88, React 19.3. Пакеты ставить через `npx expo install` |
| Angular | 22 | standalone-компоненты, signals |
| MapLibre | `@maplibre/maplibre-react-native` 11, `maplibre-gl` 6 | |
| Vitest | 5 | |

`nestjs-zod` не ставить: он ещё не поддерживает NestJS 12. Нужен свой `ZodValidationPipe` на 15 строк.

## 2. Папки

```
taxi/
├── apps/
│   ├── api/                 NestJS
│   │   ├── prisma/          schema.prisma, migrations, seed.ts
│   │   └── src/
│   │       ├── main.ts      HTTP и WebSocket
│   │       ├── worker.ts    очереди и таймеры
│   │       ├── common/      ошибки, pipe, guard, идемпотентность
│   │       └── modules/
│   ├── passenger/           Expo, приложение пассажира
│   ├── driver/              Expo, приложение водителя
│   ├── admin/               Angular
│   └── site/                одна страница, готовый HTML на двух языках
├── packages/
│   ├── shared/              Zod-схемы, типы, коды ошибок, подбор, цены, время
│   ├── i18n/                ru.json, tg.json
│   ├── tokens/              цвета, размеры (для ui и admin)
│   ├── ui/                  компоненты React Native для двух приложений
│   ├── mobile/              вход, запросы к серверу и хранение входа для двух приложений
│   └── config/              tsconfig, eslint, prettier
├── docker/                  Dockerfile, nginx, для боевого сервера Caddy и копии
├── docs/
├── docker-compose.yml       разработка
├── docker-compose.prod.yml  боевой сервер, см. 15-server.md
├── pnpm-workspace.yaml
├── turbo.json
├── CLAUDE.md
└── README.md
```

- `packages/shared` не знает про NestJS, React Native, Angular и базу. Только TypeScript и Zod.
- Правила, которые нужны и серверу, и экрану (промежуток времени, цена, подбор мест), пишем один раз в `shared`. Решает всё равно сервер.
- Приложения не импортируют код друг друга. Компоненты выносим в `packages/ui`, вход и запросы к серверу в `packages/mobile`.
- Сайт: `pnpm --filter @taxi/site build` собирает `apps/site/dist` из текстов `packages/i18n` (раздел `site`) и цветов `packages/tokens`. Скриптов на странице нет. Телефон, адрес, юрлицо и ссылки на магазины лежат в `apps/site/site.config.json`: `null` показывается как «скоро», сборка перечисляет незаполненное. Цен и сроков числами на сайте нет: их меняют в админке.
- Имена пакетов: `@taxi/shared`, `@taxi/i18n`, `@taxi/tokens`, `@taxi/ui`, `@taxi/mobile`.

## 3. Модули сервера

| Модуль | Отвечает за | Таблицы |
|---|---|---|
| `auth` | Код, сессии, вход сотрудников | OtpCode, Session, Staff, StaffSession |
| `users` | Профиль, устройства, удаление аккаунта | User, Device |
| `drivers` | Анкета, документы, машины, доступ к поездкам | Driver, DriverDocument, Vehicle |
| `catalog` | Города, маршруты, цены, места встречи | City, Route, MeetingPlace |
| `trips` | Поездки, места, заявки, статусы, подбор | Trip, TripSeat, Request, TripEvent |
| `questions` | Все вопросы с таймером | Question |
| `penalties` | Неявки, отмены, блокировки | NoShow, DriverCancellation, DriverBlock |
| `money` | Комиссия, баланс | CommissionRule, LedgerEntry |
| `tracking` | Координаты, ссылка для близких | TripLocation, ShareLink |
| `notifications` | Push, SMS, Telegram | Notification |
| `reviews` | Оценки, жалобы | Review, Complaint |
| `safety` | SOS | SosEvent |
| `files` | Файлы документов | |
| `settings` | Настройки, `GET /config` | Setting |
| `admin` | Контроллеры админки, журнал | AuditLog |
| `realtime` | WebSocket: вход, комнаты, связь серверов через Redis | |

- Модуль пишет только в свои таблицы. Чужие данные меняет через сервис другого модуля, передавая ему открытую транзакцию.
- `admin` не содержит правил: вызывает те же сервисы, что и приложения. В журнал пишет `AuditService` из `common`, в той же транзакции, что и само действие.
- Методы `/admin` закрыты, пока у них нет `@Roles(...)`. Новый метод добавь в таблицу ролей в `admin.test.ts`, иначе тест не пройдёт.
- Контроллер проверяет вход и права, правила живут в сервисах.

## 4. Как идёт изменение

```
запрос → проверка схемы → проверка прав → транзакция
                                            ├ изменить данные
                                            ├ записать TripEvent
                                            └ записать Notification (pending)
       ← ответ                        после сохранения:
                                            ├ событие в WebSocket
                                            └ задача в очередь: отправить, разбудить таймер
```

Внутри транзакции нет запросов наружу. Уведомление нельзя потерять: оно уже в базе, `worker` отправит.

`api` и `worker` это один и тот же код с разными точками входа. WebSocket между ними связан через Redis-адаптер Socket.IO.

## 5. Мобильные приложения

- Expo с **development build**, не Expo Go: нужны фоновая геопозиция, карта и кнопки в уведомлениях.
- Экраны через `expo-router`, данные через TanStack Query, формы и локальное состояние через `useState`. Отдельный менеджер состояния не нужен.
- Запросы к серверу через `useApi()`: `open` без входа, `call` от имени человека. Он сам продлевает вход, причём один раз на все запросы: повтор токена сервер примет за кражу.
- `react-native-reanimated`, `worklets` и `gesture-handler` исключены из сборки (`expo.autolinking.exclude` в `package.json` приложений): их тянет боковая шторка `expo-router`, у нас её нет, а последние версии с Expo 58 не собираются. Понадобятся: поставить через `npx expo install` и убрать из исключений.
- Ключи входа в `expo-secure-store`. Данные активной поездки и очередь без сети в `expo-sqlite`.
- Сборка: `eas build` или локально. Для iPhone локально нужен Mac.
- iPhone: платный аккаунт Apple Developer, ключ APNs. Android: проект Firebase для FCM.

### Без сети

| Работает | Как |
|---|---|
| Посмотреть номер машины, место встречи, телефон, список пассажиров | Сохранено на телефоне |
| Посадка, «Не пришёл», выезд, завершение | В очередь с временем на телефоне и `Idempotency-Key`, отправляются по порядку |
| Координаты водителя | Копятся до 12 часов, уходят пачкой |

Занять место, взять группу и ответить на вопрос без сети нельзя: показываем «Нет связи» и кнопку «Повторить».

### Карта и геопозиция

- Линия дороги маршрута хранится в базе (`Route.polyline`). Время в пути считаем по пройденной части линии. Сервер маршрутов в первой версии не нужен.
- Плитки карты: свой источник или платный поставщик с ключом. Публичный сервер OpenStreetMap в приложении использовать нельзя, это против его правил.
- «На карте» и «Открыть навигатор» открывают карты телефона с точкой.
- Координаты водителя: раз в 30–60 секунд, только от «Едем» до «Завершить». Google и Apple требуют понятного объяснения, зачем фоновая геопозиция. Текст разрешения и описание для магазинов в задачах.

## 6. Файлы документов

Интерфейс `FileStorage` с одной реализацией: зашифрованные файлы (AES-256-GCM, ключ `FILES_KEY`) на томе Docker. Отдаёт только API после проверки прав. Если понадобится S3, меняется одна реализация.

- Снимок принимаем в память, проверяем и пересохраняем через `sharp`: JPEG до 2000 точек, без места съёмки. Открытый снимок на диск не попадает.
- Имя файла подписано вместе с содержимым: подменённый или испорченный файл не откроется.
- Файл пишется до транзакции. Не сохранилось или прислали повтор: файл удаляется.
- Снимок, который модератор ещё не смотрел, при замене удаляется вместе с записью. Проверенные остаются. Сколько хранить, скажет юрист.
- Потеряли `FILES_KEY`: документы не открыть. Копию ключа хранить отдельно от копии файлов.

## 7. Docker

Мобильные приложения в Docker не запускаются. Всё остальное запускается. Здесь описана разработка, боевой сервер в [15-server.md](15-server.md).

`docker-compose.yml`:

```yaml
name: taxi

x-api: &api
  build:
    context: .
    dockerfile: docker/api.Dockerfile
  env_file: .env
  environment:
    # образ сам по себе боевой, а там запрещён вход с кодом из журнала
    NODE_ENV: ${NODE_ENV:-development}
    DATABASE_URL: postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB}
    REDIS_URL: redis://redis:6379
    FILES_DIR: /data/files

services:
  db:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB}
    # порт меняется в .env: 5432 часто занят PostgreSQL, установленным без Docker
    ports: ['127.0.0.1:${POSTGRES_PORT:-5432}:5432']
    volumes:
      - db:/var/lib/postgresql/data
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U $${POSTGRES_USER} -d $${POSTGRES_DB}']
      interval: 5s
      retries: 20
    restart: unless-stopped

  redis:
    image: redis:8-alpine
    command: ['redis-server', '--appendonly', 'yes', '--maxmemory-policy', 'noeviction']
    ports: ['127.0.0.1:6379:6379']
    volumes:
      - redis:/data
    healthcheck:
      test: ['CMD', 'redis-cli', 'ping']
      interval: 5s
      retries: 20
    restart: unless-stopped

  migrate:
    <<: *api
    command: ['pnpm', '--filter', '@taxi/api', 'db:deploy']
    restart: 'no'
    profiles: ['full']
    depends_on:
      db: { condition: service_healthy }

  api:
    <<: *api
    volumes:
      - files:/data/files
    ports: ['3000:3000']
    profiles: ['full']
    depends_on:
      migrate: { condition: service_completed_successfully }
      redis: { condition: service_healthy }
    healthcheck:
      test: ['CMD', 'wget', '-qO-', 'http://127.0.0.1:3000/health']
      interval: 5s
      retries: 20
    restart: unless-stopped

  # отправляет уведомления, порт наружу не нужен
  worker:
    <<: *api
    command: ['node', 'apps/api/dist/worker.js']
    profiles: ['full']
    depends_on:
      migrate: { condition: service_completed_successfully }
      redis: { condition: service_healthy }
    restart: unless-stopped

  admin:
    build:
      context: .
      dockerfile: docker/admin.Dockerfile
    ports: ['4200:80']
    profiles: ['full']
    depends_on:
      api: { condition: service_healthy }
    restart: unless-stopped

volumes:
  db:
  redis:
  files:
```

- Каждый день: `docker compose up -d` поднимает только базу и Redis. `api`, `worker` и админка запускаются через `pnpm dev`.
- Всё вместе: `docker compose --profile full up -d --build`.

`docker/api.Dockerfile`:

```dockerfile
FROM node:24-alpine
RUN apk add --no-cache openssl && npm install -g pnpm@12.30.1
WORKDIR /app
COPY . .
# --filter ставит только нужное серверу, без React Native. Скачанное хранится в кеше сборки
RUN --mount=type=cache,id=pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store --filter "@taxi/api..." \
 && pnpm --filter "@taxi/api" db:generate \
 && pnpm --filter "@taxi/api..." build
ENV NODE_ENV=production
RUN mkdir -p /data/files && chown -R node:node /data/files
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
```

`docker/admin.Dockerfile`:

```dockerfile
FROM node:24-alpine AS build
RUN npm install -g pnpm@12.30.1
WORKDIR /app
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store --filter "@taxi/admin..." \
 && pnpm --filter "@taxi/admin..." build

FROM nginx:alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/admin/dist/admin/browser /usr/share/nginx/html
```

В `docker/nginx.conf`: `/v1/` и `/socket.io/` проксируются на `api:3000` (для второго нужны заголовки `Upgrade`), остальное отдаёт `index.html`. Адрес запроса не меняем: cookie входа сотрудника выдана для `/v1/admin`. При разработке то же делает `apps/admin/proxy.conf.json`. В `.dockerignore`: `node_modules`, `dist`, `.expo`, `.env`, `.git`, папки `android` и `ios`.

- pnpm не запускает установочные скрипты пакетов сам. Нужным (`prisma`, `@prisma/engines`, `esbuild`) разрешить в `pnpm-workspace.yaml`.
- Скрипты `@taxi/api`: `db:migrate` (`prisma migrate dev`), `db:deploy` (`prisma migrate deploy`), `db:seed` (`prisma db seed`). В корне есть команды с теми же именами.
- Сбросить вход сотруднику без админки (`STAFF-3`): `docker compose --profile full exec api node apps/api/dist/staff-reset.js admin`. На своём компьютере после сборки: `pnpm --filter @taxi/api staff:reset admin`.
- Сервис `migrate` применяет миграции и завершается, `api` ждёт его. Начальные данные он не вносит: `docker compose --profile full run --rm migrate pnpm --filter @taxi/api db:seed`. Вымышленных людей он добавит, только если `NODE_ENV` не `production`.
- Клиент Prisma (`apps/api/src/generated`) в git не хранится. `turbo` создаёт его сам, вручную: `pnpm --filter @taxi/api db:generate`.
- `worker` (`node apps/api/dist/worker.js`) отправляет уведомления и делает всё, что происходит по времени: список в [06-matching-and-timers.md](06-matching-and-timers.md), раздел 5. Не запущен: сообщения и сроки ждут в базе, опоздавшие уведомления не уйдут. События на экраны он передаёт серверам через Redis.

## 8. Переменные окружения

`.env.example` лежит в репозитории, `.env` нет. Сервер проверяет их через Zod при запуске и не стартует, если чего-то не хватает.

| Переменная | Пример для разработки | Зачем |
|---|---|---|
| `NODE_ENV` | `development` | На боевом сервере **обязательно** `production`: запрещает `console` и секреты из `.env.example`, не создаёт вымышленных людей |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | `taxi`, `taxi`, `taxi` | База |
| `POSTGRES_PORT` | `5432` | Порт базы на компьютере. Занят: поменять здесь и в `DATABASE_URL` |
| `DATABASE_URL` | `postgresql://taxi:taxi@localhost:5432/taxi` | Для запуска без Docker |
| `REDIS_URL` | `redis://localhost:6379` | |
| `TRUST_PROXY_HOPS` | `0` | Сколько своих прокси перед API. На боевом сервере `1`, его ставит `docker-compose.prod.yml`, иначе лимит по адресу посчитает всех за одного |
| `API_URL`, `ADMIN_URL` | `http://localhost:3000`, `http://localhost:4200` | Ссылки, CORS |
| `JWT_SECRET`, `STAFF_JWT_SECRET` | случайные | Разные для людей и сотрудников. Вторым зашифрованы секреты кодов: сменили его, сбросьте вход всем сотрудникам |
| `FILES_KEY`, `FILES_DIR` | 32 байта base64. Папка: в Docker `/data/files`, у разработчика `.files` (от `apps/api`) | Документы |
| `ADMIN_INITIAL_PASSWORD` | `dev-only-admin` | Первый вход |
| `OTP_PROVIDER` | `console` | `console`, `live` |
| `SMS_PROVIDER` | `console` | `console`, `osonsms` |
| `PUSH_PROVIDER` | `console` | `console`, `expo` |
| `TELEGRAM_GATEWAY_TOKEN` | | Код входа |
| `SMS_API_URL`, `SMS_API_KEY`, `SMS_LOGIN`, `SMS_SENDER` | | OsonSMS: `https://api.osonsms.com`, токен, логин и имя отправителя из договора |
| `MAP_STYLE_URL` | | Карта |
| `SENTRY_DSN` | | Ошибки сервера, см. [15](15-server.md), раздел 6. Пусто: только в журнале |
| `SENTRY_ADMIN_DSN` | | Ошибки админки. Нужен при сборке боевого `web` |
| `EXPO_PUBLIC_API_URL` | `http://192.168.x.x:3000` | В приложениях. Адрес компьютера в сети, не `localhost` |

`console` пишет код и сообщения в журнал сервера. С ним можно разрабатывать без договоров с Telegram и SMS. На боевом сервере `console` запрещён: сервер не запустится.

## 9. Ветки и проверки

- Ветка на задачу: `T-203-seat-hold`. В `main` только через запрос на слияние.
- Проверки в CI: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` (`.github/workflows/ci.yml`). Сверка ключей `ru.json` и `tg.json` это тест в `packages/i18n`, `prisma validate` проверяет схему.
- Миграции только вперёд. Чужую применённую миграцию не правим.
- Меняешь схему запроса: сначала `packages/shared` и [05-api.md](05-api.md), потом сервер и экраны.
