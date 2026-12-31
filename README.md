# [НАЗВАНИЕ]

Сервис междугородного такси в Таджикистане. Пассажиры с похожим временем собираются в одну машину, проверенный водитель берёт готовую группу. Первый маршрут: Худжанд — Душанбе.

## Начать работу

```bash
git clone https://github.com/isoboi/taxi.git && cd taxi
nvm install && npm install -g pnpm@12.30.1
pnpm install
claude
```

В Claude Code напишите:

> прочитай md файлы и продолжай

Он сам узнает правила, посмотрит, что уже сделано, выберет свободную задачу и покажет план. Порядок записан в [CLAUDE.md](CLAUDE.md), задачи и отметки о готовности в [13-tasks](docs/13-tasks.md). В новом терминале сначала `nvm use`.

## Из чего состоит

| Папка | Что это | Технология |
|---|---|---|
| `apps/api` | Сервер | NestJS, Prisma, PostgreSQL, Redis |
| `apps/passenger` | Приложение пассажира, Android и iPhone | React Native, Expo |
| `apps/driver` | Приложение водителя, Android и iPhone | React Native, Expo |
| `apps/admin` | Админ-панель | Angular |
| `apps/site` | Страница сайта: `pnpm --filter @taxi/site build`, открыть `apps/site/dist/index.html` | HTML |
| `packages/*` | Общие типы, правила, тексты, компоненты | TypeScript |

## Что нужно

- Node.js 24 (не ниже 24.15), pnpm 12, Docker
- Android Studio для Android
- Mac с Xcode или EAS Build для iPhone

## Запуск

> `pnpm test` тоже нужен Docker: тесты сервера поднимают свою временную базу. Порт 5432 занят: поменяйте `POSTGRES_PORT` и `DATABASE_URL` в `.env`.

```bash
cp .env.example .env
pnpm install
docker compose up -d
pnpm db:migrate
pnpm db:seed
pnpm dev
```

- API: <http://localhost:3000/health>
- Админка: <http://localhost:4200>
- Код входа в разработке печатается в журнале сервера.

Приложение на телефоне:

```bash
cp apps/passenger/.env.example apps/passenger/.env   # вписать адрес компьютера в сети
pnpm --filter @taxi/passenger android   # первая сборка, потом достаточно start
pnpm --filter @taxi/passenger start
```

Телефон и компьютер должны быть в одной сети. Expo Go не подходит, нужна своя сборка.

Всё в Docker, кроме приложений: `docker compose --profile full up -d --build`.

## Документы

| Файл | О чём |
|---|---|
| [CLAUDE.md](CLAUDE.md) | Правила для Claude Code |
| [01-product](docs/01-product.md) | Что делаем, словарь, что не входит |
| [02-business-rules](docs/02-business-rules.md) | **Все правила и числа** |
| [03-architecture](docs/03-architecture.md) | Стек, папки, Docker |
| [04-database](docs/04-database.md) | Схема, статусы, защита мест |
| [05-api](docs/05-api.md) | Методы, ошибки, WebSocket |
| [06-matching-and-timers](docs/06-matching-and-timers.md) | Подбор группы, таймеры |
| [07-passenger-app](docs/07-passenger-app.md) | Экраны пассажира |
| [08-driver-app](docs/08-driver-app.md) | Экраны водителя |
| [09-admin](docs/09-admin.md) | Админка |
| [10-notifications](docs/10-notifications.md) | Тексты и каналы |
| [11-design-system](docs/11-design-system.md) | Цвета, шрифт, компоненты |
| [12-testing-security](docs/12-testing-security.md) | Тесты, приёмка, безопасность |
| [13-tasks](docs/13-tasks.md) | **С чего начать** |
| [14-accounts](docs/14-accounts.md) | Аккаунты, ключи, поставщики |
| [15-server](docs/15-server.md) | Боевой сервер: установка, обновление, копии |

## С чего начать команде

1. Всем прочитать `01` и `02`.
2. Посмотреть раздел 13 в `02`: там решения, которые владелец ещё не подтвердил.
3. Разделить направления: `BE`, `MOB`, `ADM`, `OPS`. T-004 и T-008 начать первыми.
4. Каждому открыть Claude Code и написать «прочитай md файлы и продолжай».
