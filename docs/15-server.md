# Боевой сервер

Для T-605. Установка, обновление, копии и восстановление. Сообщения дежурному и Sentry в приложениях ещё не сделаны.

Всё описано в `docker-compose.prod.yml`. Файл самостоятельный, вместе с `docker-compose.yml` его не запускают.

```
интернет → web (Caddy, 80 и 443) ┬ сайт
                                 ├ админка
                                 └ api ─ db, redis
           worker ─ db, redis      backup ─ db, документы
```

- Наружу открыт только `web`. У базы, Redis и копий нет даже выхода в интернет.
- Сертификаты Caddy получает и продлевает сам.
- Адрес API отвечает на `/v1`, `/socket.io` и `/health`. Методы `/v1/admin` доступны только через адрес админки.
- Запросы Caddy в журнал не пишет: в адресах бывают номера заявок.

## 1. Что нужно

- Сервер в Таджикистане с Linux ([12](12-testing-security.md), раздел 4), Docker и Compose не старше 2.12.
- Три адреса, которые ведут на сервер: сайт, админка, API. Например `название.tj`, `admin.название.tj`, `api.название.tj`.
- Открыты порты 80, 443 (TCP и UDP) и SSH, остальное закрыто.
- Ключи из [14](14-accounts.md): без Telegram, SMS и Expo сервер в боевом режиме не запустится.
- Второе место для копий, не на этом сервере.

## 2. Ключ копий

Копия базы зашифрована открытым ключом. Закрытый на сервере не хранится: кто взломал сервер, старые копии не прочитает.

На **своём** компьютере, из папки проекта:

```bash
docker build -t taxi-prod-backup docker/backup
docker run --rm --entrypoint age-keygen taxi-prod-backup > backup-key.txt
```

- Строку `age1…` вписать в `BACKUP_PUBLIC_KEY`.
- Файл `backup-key.txt` хранить у двух людей, в git и на сервер не класть.

**Отдельно от сервера хранить:** `backup-key.txt` и сам `.env`. Без первого не открыть копию базы, без `FILES_KEY` не открыть документы водителей, без `STAFF_JWT_SECRET` сотрудникам придётся сбросить вход.

## 3. Установка

```bash
git clone https://github.com/isoboi/taxi.git && cd taxi
cp docker/env.prod.example .env && chmod 600 .env    # заполнить
sudo mkdir -m 700 /srv/taxi-backups
docker compose -f docker-compose.prod.yml up -d --build
```

До этого заполнить `apps/site/site.config.json`: сайт собирается вместе с `web`. Миграции и начальные данные вносит сервис `migrate`, API ждёт его.

Проверить:

- [ ] `https://api.…/health` отвечает `{"status":"ok"}`, сайт и админка открываются.
- [ ] Вход `admin` с временным паролем, смена пароля, код из приложения. Второй администратор создан (`STAFF-3`).
- [ ] Код входа пришёл в Telegram и по SMS.
- [ ] `docker compose -f docker-compose.prod.yml exec backup backup.sh now` сделала копию, пробное восстановление из раздела 5 прошло.
- [ ] С другого компьютера порты 3000, 5432 и 6379 закрыты.

## 4. Обновление

```bash
git pull --ff-only
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml exec backup backup.sh now
docker compose -f docker-compose.prod.yml up -d
docker image prune -f
```

Миграции и новые настройки применяются сами до запуска API. Цены и настройки, изменённые в админке, остаются. Пока API перезапускается, приложения несколько секунд показывают «Нет связи». Миграции только вперёд: вернуться на старую версию после миграции можно только восстановлением копии.

## 5. Копии и восстановление

Каждый день после `BACKUP_HOUR` по Душанбе `backup` складывает в `BACKUP_DIR` папку `2026-12-31_030000`:

| Внутри | Что это |
|---|---|
| `db.dump.age` | Вся база, зашифрована |
| `files/` | Документы и QR. Они и так зашифрованы `FILES_KEY`. Неизменённые файлы места второй раз не занимают |

Не получилось: повтор каждые 10 минут, в журнале «ОШИБКА». Свежей копии нет больше 26 часов: `docker compose ps` показывает у `backup` состояние `unhealthy`. Старше `BACKUP_KEEP_DAYS` удаляются, но только после удачной новой. Redis не копируем: сроки и уведомления лежат в базе.

### Второе место

Копия на том же диске не спасёт от его поломки. Второй сервер забирает копии сам, тогда взломанный боевой сервер не сможет их стереть. В его cron, каждый день в 5:00:

```bash
rsync -aH backup@сервер:/srv/taxi-backups/ /srv/taxi-backups/ --exclude .partial
```

`-H` обязателен, иначе одинаковые документы займут место много раз. `--delete` не ставить. Папка доступна только root, поэтому пользователю `backup` дать чтение через `rrsync -ro` и sudo.

### Раз в месяц: пробное восстановление

Копия разворачивается в отдельную базу, сравнивается и удаляется. Боевая не меняется.

```bash
docker compose -f docker-compose.prod.yml run --rm -T restore check 2026-12-31_030000 < backup-key.txt
```

Ключ передаётся через ввод и на диске сервера не остаётся. Удобнее запускать со своего компьютера: `ssh сервер "cd taxi && docker compose … check …" < backup-key.txt`. Без имени копии команда покажет список.

В конце должно быть «восстанавливается, все файлы на месте», число строк близко к нынешнему. Редкий случай: водитель заменил непроверенный снимок ровно во время копирования, тогда одного файла не хватит. Повторить на другой копии.

### Настоящее восстановление

**Новый сервер.** Вернуть `.env`, положить копию в `BACKUP_DIR`, затем:

```bash
docker compose -f docker-compose.prod.yml up -d --wait db
docker compose -f docker-compose.prod.yml run --rm -T restore apply 2026-12-31_030000 < backup-key.txt
docker compose -f docker-compose.prod.yml up -d --build
```

**База испорчена, сервер цел.** В непустую базу `apply` ничего не запишет, поэтому старую сначала переименовать, а не удалять:

```bash
docker compose -f docker-compose.prod.yml stop api worker backup
docker compose -f docker-compose.prod.yml exec db psql -U taxi postgres -c 'alter database taxi rename to taxi_broken'
docker compose -f docker-compose.prod.yml exec db psql -U taxi postgres -c 'create database taxi'
docker compose -f docker-compose.prod.yml run --rm -T restore apply 2026-12-31_030000 < backup-key.txt
docker compose -f docker-compose.prod.yml up -d
```

Всё, что произошло после копии, пропадёт: занятые места, отметки, новые документы. Диспетчеру обзвонить людей с поездками на ближайшие сутки. `taxi_broken` удалить, когда всё проверено.

## 6. Ошибки в Sentry

Сервер, `worker` и админка отправляют сбои в Sentry. Адрес не задан: ошибки остаются только в журнале, всё работает.

1. На <https://sentry.io> создать два проекта: Node.js для сервера и Angular для админки.
2. В настройках обоих включить «Prevent Storing of IP Addresses»: адрес сотрудника виден Sentry при самой отправке.
3. Адреса (DSN) вписать в `SENTRY_DSN` и `SENTRY_ADMIN_DSN`, затем `docker compose -f docker-compose.prod.yml up -d --build`. Адрес админки попадает в образ `web` при сборке. Он не секрет: его видит любой, кто открыл страницу.

**Что уходит:** вид ошибки, очищенный текст, место в коде и метки: часть системы (`app`), шаблон адреса (`route`), номер запроса (`requestId`), работа `worker` (`job`), номер записи (`item`), раздел админки (`page`). Больше ничего: событие собирается заново из списка разрешённых полей (`packages/shared/src/error-report.ts`).

- Адреса, тела запросов, cookie, нажатия и значения переменных не уходят.
- Телефоны, координаты и всё в кавычках из текста вырезаны. Текст ошибок базы скрыт целиком.
- Подробности искать в журнале по номеру: `docker compose -f docker-compose.prod.yml logs api | grep <requestId>`.
- Имя человека в тексте своей ошибки распознать нельзя: в `new Error(…)` данные людей не пишем.

Одинаковую ошибку сервер отправляет не чаще раза в 5 минут: `worker` повторяет работу каждые 2 секунды, а число событий в Sentry ограничено тарифом. Отказы по правилам (место заняли, нет прав) ошибками не считаются.
