# API

REST для действий, WebSocket для обновлений. Схемы запросов и ответов лежат в `packages/shared` (Zod), типы для сервера, приложений и админки выводятся из них. Этот файл описывает договорённости и список методов.

## 1. Общие правила

- Адрес: `/v1/...` для приложений, `/v1/admin/...` для админки.
- `GET /health` без версии и входа: `{ "status": "ok" }`. Для Docker и наблюдения. Не отвечает база или Redis: `503`, что именно, видно в журнале.
- Формат JSON, поля в `camelCase`.
- Время: ISO 8601 с поясом (`2026-12-26T10:00:00+05:00`). День: `2026-12-26`.
- Деньги: целые дирамы.
- Вход: `Authorization: Bearer <access>`. Access живёт `access_ttl_min`, refresh `refresh_ttl_days` и меняется при каждом обновлении. Вход нужен всем методам, кроме помеченных «без входа».
- Заголовок `X-App: passenger` или `driver` и `X-App-Version`. Слишком старая версия получает `426 UPDATE_REQUIRED`.
- `Accept-Language: ru` или `tg`.
- Все методы, которые что-то меняют, принимают `Idempotency-Key` (UUID). Для занятия места, взятия поездки, посадки, выезда, завершения и пополнения он **обязателен**. Повтор с тем же ключом возвращает прежний ответ, с тем же ключом и другим телом `409 IDEMPOTENCY_MISMATCH`. После ошибки ключ свободен, запрос можно повторить. Методы до входа ключ не принимают: там работает ограничение частоты.
- В каждом ответе есть `X-Request-Id`, по нему запрос ищут в журнале.
- Списки: `?cursor=&limit=`, ответ `{ items, nextCursor }`.

### Ошибка

```json
{
  "code": "SEAT_TAKEN",
  "message": "Это место только что заняли",
  "details": { "seats": [{ "seatNo": 4, "status": "taken" }] }
}
```

Приложение смотрит на `code` и берёт текст из `packages/i18n`. `message` нужен для журнала.

| Код | HTTP | Когда | Что показывает приложение |
|---|---|---|---|
| `VALIDATION` | 400 | Неверные данные | Подсказка у поля, `details.fields: [{ path, code }]` |
| `UNAUTHORIZED` | 401 | Нет или истёк вход | Обновить токен, потом экран входа |
| `FORBIDDEN` | 403 | Нет прав | |
| `NOT_FOUND` | 404 | Нет или не ваше | |
| `SEAT_TAKEN` | 409 | Место заняли раньше, `SEAT-5` | «Место только что заняли», `details.seats` обновляет схему |
| `TRIP_FULL` | 409 | Мест не осталось | «Мест больше нет», `details.seats` и `details.alternatives` (`SEAT-17`), карточки как в поиске |
| `HOLD_EXPIRED` | 409 | Время удержания вышло | Вернуться к выбору места |
| `GROUP_TAKEN` | 409 | Группу взял другой водитель | «Эту группу только что взяли», обновить список |
| `TRIP_CHANGED` | 409 | Состав изменился, пока водитель смотрел | Показать новый состав |
| `TRIP_TIME_CHANGED` | 409 | `TIME-12` | Показать новое время, `details.window`, `details.departsAt`. Согласен: повторить с новым `seenTime` и новым ключом |
| `TRIP_CLOSED` | 409 | `SEAT-15` | Другие машины |
| `TIME_CONFLICT` | 409 | `TIME-9`, `DRV-9` | Когда занято, `details.busy: { start, end }` |
| `TIME_PASSED` | 409 | `min_lead_min`, `TIME-13` | На это время машину уже не собрать, выбрать другое |
| `TOO_MANY_REQUESTS_ACTIVE` | 409 | `TIME-9` | Открыть «Мои поездки» |
| `QUESTION_CLOSED` | 409 | Вопрос уже закрыт | Показать текущее состояние |
| `PASSENGER_RESTRICTED` | 403 | `CANC-6` | «Позвоните диспетчеру» |
| `DRIVER_NOT_APPROVED` | 403 | `DRV-1` | Экран документов |
| `DRIVER_BLOCKED` | 403 | `CANC-8` | Экран блокировки, `details.until` |
| `DOCUMENT_EXPIRED` | 403 | `DOC-1` | Экран документов |
| `LOW_BALANCE` | 409 | `COM-7` | Экран баланса, `details.need`, `details.balance` |
| `TOO_EARLY` | 409 | `BOARD-3` | Через сколько минут можно |
| `IDEMPOTENCY_MISMATCH` | 409 | Ключ уже использован для другого запроса | «Попробуйте ещё раз» с новым ключом |
| `OTP_INVALID`, `OTP_EXPIRED` | 400 | Код неверный. Код вышел, использован или кончились попытки | Ввести ещё раз, `details.attemptsLeft`. Получить новый |
| `OTP_NOT_SENT` | 409 | Код не ушёл, например нет Telegram | «Получить по SMS», ждать минуту не нужно |
| `RATE_LIMITED` | 429 | Слишком часто | `details.retryAfterSec` |
| `UPDATE_REQUIRED` | 426 | Старая версия | «Обновите приложение» |
| `INTERNAL` | 500 | | «Попробуйте ещё раз» |

## 2. Вход и профиль

| Метод | Что делает |
|---|---|
| `POST /auth/code` | Без входа. `{ phone, channel: "telegram" \| "sms", language? }` → `{ expiresAt, resendAfterSec }`. Лимиты: настройки `otp_*`. Телефон `+992` и 9 цифр. `language` это язык SMS, без него `ru` |
| `POST /auth/verify` | Без входа. `{ phone, code, name?, language, app }` → `{ access, refresh, user, isNew }`. Новый человек без имени: `VALIDATION` с полем `name`, код остаётся в силе |
| `POST /auth/refresh` | Без входа. `{ refresh }` → `{ access, refresh }`. Повтор прежнего токена в течение `refresh_grace_sec` вернёт тот же новый, позже закроет все входы человека |
| `POST /auth/logout` | Без входа. `{ refresh }` → `204`. Доступ пропадает сразу |
| `GET /me`, `PATCH /me` | Имя, язык |
| `DELETE /me` | Удаление аккаунта, `REG-5` |
| `PUT /me/device` | `{ pushToken, platform, pushEnabled }` |
| `GET /config` | Без входа. Настройки для экранов, телефон диспетчера, экстренные номера. Поля в `packages/shared/src/settings.ts`. Версию приложения добавит T-610 |

## 3. Пассажир

| Метод | Что делает |
|---|---|
| `GET /catalog/routes` | Маршруты, цены за место, города и действующие места встречи, названия сразу на двух языках. Закрытый маршрут или город и город без места встречи не отдаём |
| `GET /trips/search?routeId&date&time&shift&seats` | Подходящие машины и группы → `{ now, items }`. `outside=true`: машины позже промежутка (`TIME-16`) |
| `GET /trips/now?routeId&seats` | «Сейчас» (`TIME-15`): `{ now, items }`, `now` это часы сервера |
| `GET /trips/{id}` | Для показа перед выбором места. В поездку сесть уже нельзя и человек не в ней: `NOT_FOUND` |
| `POST /trips/{id}/hold` | `{ seats: [4] }` → `{ now, expiresAt, seats }`, `seats` это все 4 места. Новый вызов заменяет прошлый выбор, и в другой машине тоже (`SEAT-14`) |
| `DELETE /trips/{id}/hold` | Отпустить → `204` |
| `POST /trips/{id}/take` | `{ seats, seenTime: { start, end }, search?: { time, shift }, rider?: { name, phone } }` → `{ requestId, status, price, trip }` |
| `POST /requests` | Своя или срочная заявка → заявка |
| `GET /requests?scope=active\|past` | «Мои поездки»: впереди от старых заявок к новым, прошлые наоборот |
| `GET /requests/{id}` | Всё для экранов 5 и 6. Номер машины и телефон водителя добавит T-301 |
| `PATCH /requests/{id}/time` | «Изменить время», `TIME-10`. `{ time, shift }` → заявка. Водитель уже есть: `TRIP_CHANGED` |
| `GET /requests/{id}/cancel-preview` | `{ isFree, reason, noShowCount }`, показать до отмены. Будет в T-404 |
| `POST /requests/{id}/cancel` | → заявка. Пока водителя нет, всегда бесплатно (`CANC-5`). Водитель уже есть: `TRIP_CHANGED` до T-404. Повторная отмена отвечает так же |
| `POST /requests/{id}/agree-short` | «Выехать втроём», `SHORT-5` |
| `POST /questions/{id}/answer` | `{ answer }`, ответ на любой вопрос |
| `POST /trips/{id}/share` | → `{ url }` |
| `POST /trips/{id}/reviews` | `{ targetId, stars, tags, comment }` |
| `POST /trips/{id}/complaints` | `{ text }` |
| `POST /sos` | `{ tripId?, lat?, lng? }` |

### `POST /requests`

```json
{
  "routeId": "0193f7c2-6a51-7d1e-9c1b-4f5a2b7c8d90",
  "date": "2026-12-26",
  "time": "09:00",
  "shift": "min60",
  "seatsCount": 1,
  "seatWish": "front",
  "frontFallback": "back",
  "isUrgent": false,
  "rider": { "name": "Мадина", "phone": "+992900000000" }
}
```

`rider` нужен только при заказе другому. Для срочной заявки `date`, `time` и `shift` не передаются. `whole_car` только вместе с 4 местами.

**Заявка в ответе** (`requestViewSchema`): статус, желаемое время и промежуток человека, `seats` и `price` этой заявки, `rider`, `trip` (поездка глазами пассажира). `isShownToDrivers`: можно писать «Группу уже видят водители».

### Поездка глазами пассажира

```json
{
  "id": "0193f7c2-8b10-7a44-8f0e-1c2d3e4f5a6b",
  "status": "gathering",
  "from": { "cityId": "…", "city": { "ru": "Худжанд", "tg": "Хуҷанд" }, "place": { "id": "…", "name": { "ru": "…", "tg": "…" }, "lat": 40.28, "lng": 69.62, "arriveBeforeMin": 10 } },
  "to": { "…": "так же, как from" },
  "window": { "start": "2026-12-26T09:00:00+05:00", "end": "2026-12-26T10:00:00+05:00" },
  "departsAt": null,
  "arriveBy": null,
  "seats": [
    { "seatNo": 1, "status": "taken", "price": 17000, "wantedTime": "09:30" },
    { "seatNo": 2, "status": "held", "price": 15000 },
    { "seatNo": 3, "status": "free", "price": 15000 },
    { "seatNo": 4, "status": "mine", "price": 15000, "wantedTime": "09:00" }
  ],
  "holdExpiresAt": null,
  "driver": null,
  "version": 3,
  "now": "2026-12-26T06:00:00+05:00"
}
```

- `mine` это и выбранное сейчас, и уже занятое мной место. Держу ли я выбор, видно по `holdExpiresAt`.
- `now` это часы сервера: отсчёт «Держим место» считаем от них.
- `seenTime` в `take` это время, которое было на экране: `window` или `departsAt` дважды. По нему сервер понимает, с чем человек согласился (`TIME-6`, `TIME-12`). Нет `search`: человек выбрал машину сам, например в «Сейчас».

- Карточка в поиске (`tripCardSchema`): `window` это время **вместе с этим пассажиром**, `people` сколько мест занято, `driver: null` значит группа. Машину, где свободных мест меньше, чем нужно, не отдаём.
- Имён, телефонов и идентификаторов попутчиков в ответе **нет совсем**, даже скрытых полей.
- `driver` до взятия `null`. В поиске: имя, рейтинг, модель и цвет. Номер машины и телефон только у тех, кто занял место.
- Координаты в примере приблизительные.

## 4. Водитель

| Метод | Что делает |
|---|---|
| `GET /driver/me` | Статус проверки, блокировка, баланс (если ставка больше 0) |
| `POST /driver/documents` | `multipart`: `type`, файл до 10 МБ, `number`, `expiresAt` |
| `PUT /driver/vehicle`, `PUT /driver/qr` | Машина, картинка QR |
| `POST /driver/submit` | Отправить на проверку |
| `GET /driver/groups?routeId&date` | Вкладка «Группы» |
| `GET /driver/groups/{tripId}` | Состав: места, цены, рейтинг, комиссия, сколько получит |
| `POST /driver/groups/{tripId}/accept` | `{ version }`. Изменился состав: `TRIP_CHANGED` |
| `GET /driver/requests?routeId&date` | Вкладка «Заявки» |
| `POST /driver/requests/{id}/accept` | `{ tripId? }`. Без `tripId` создаёт «Мою машину» |
| `POST /driver/trips` | «Свои пассажиры»: `{ routeId, date, time, wait, ownSeats }` |
| `GET /driver/trips?scope=active\|past` | |
| `GET /driver/trips/{id}` | После взятия: имена, телефоны, места |
| `PATCH /driver/trips/{id}/time` | `DRV-11` |
| `GET /driver/trips/{id}/offers` | «Нашли двоих» |
| `POST /driver/trips/{id}/offers/{requestId}` | `{ action: "take" \| "skip" }` |
| `GET /driver/trips/{id}/cancel-preview` | Какая это отмена по счёту, что будет |
| `POST /driver/trips/{id}/cancel` | `{ reason, comment? }` |
| `POST /driver/trips/{id}/arrived` | «Подъехал» |
| `POST /driver/trips/{id}/board` | `{ requestId, seats, at }` |
| `POST /driver/trips/{id}/no-show` | `{ requestId, at }` |
| `POST /driver/trips/{id}/extra-passenger` | `{ requestId, seatNo, at }`, `BOARD-5` |
| `POST /driver/trips/{id}/start` | `{ at }` |
| `POST /driver/trips/{id}/locations` | `{ points: [{ lat, lng, at }] }`, до 500 точек |
| `POST /driver/trips/{id}/complete` | `{ at, payments: [{ requestId, method }] }` |
| `GET /driver/balance` | Остаток и история. При ставке 0% ответ `{ enabled: false }` |

`at` это время на телефоне. Действия без сети приходят позже, сервер хранит и время телефона, и время получения.

Причины отмены: `vehicle_problem`, `illness`, `plans_changed`, `other`.

## 5. Админка

Вход: `POST /admin/auth/login` `{ login, password }`, потом `POST /admin/auth/totp` `{ code }`. Сессия 12 часов, в `httpOnly` cookie, с защитой от CSRF.

| Метод | Права |
|---|---|
| `GET /admin/summary`, `GET /admin/attention` | все |
| `POST /admin/requests/search`, `POST /admin/requests` | диспетчер, админ |
| `POST /admin/trips/{id}/hold`, `DELETE /admin/trips/{id}/hold` | диспетчер, админ. Место держит сотрудник |
| `GET /admin/trips`, `GET /admin/trips/{id}` | диспетчер, админ |
| `POST /admin/trips/{id}/assign-driver`, `/cancel` | диспетчер, админ |
| `POST /admin/questions/{id}/answer` | диспетчер, админ |
| `POST /admin/requests/{id}/release` | диспетчер, админ |
| `POST /admin/no-shows/{id}/remove` | диспетчер, админ |
| `GET /admin/drivers`, `GET /admin/drivers/{id}` | модератор, админ, диспетчер без документов |
| `POST /admin/documents/{id}/review` | модератор, админ |
| `POST /admin/drivers/{id}/decision` | модератор, админ |
| `GET /admin/files/{key}` | модератор, админ. Каждый просмотр в журнал |
| `DELETE /admin/users/{id}` | диспетчер, админ. Удаление аккаунта по звонку, `REG-5`. Запись в журнал |
| `GET /admin/blocks` | все |
| `POST /admin/blocks/{id}/lift` | админ, `{ reason }` |
| `GET,POST,PATCH /admin/cities`, `/routes`, `/meeting-places` | читают все, меняет админ |
| `GET,POST /admin/commission-rules` | админ |
| `GET /admin/ledger`, `POST /admin/ledger/correction` | админ |
| `GET,PATCH /admin/complaints`, `/sos` | диспетчер, админ |
| `GET,PATCH /admin/settings` | админ |
| `GET,POST,PATCH /admin/staff`, `GET /admin/audit` | админ |

## 6. WebSocket

Socket.IO, путь `/socket.io`, вход тем же access-токеном.

| Комната | Кто может войти |
|---|---|
| `user:{id}` | сам пользователь, автоматически |
| `trip:{id}` | участники. До выбора места: любой пассажир, получает только занятость мест |
| `feed:{routeId}:{date}` | одобренные водители |
| `admin` | сотрудники |

| Событие | Данные | Куда |
|---|---|---|
| `seats.changed` | `{ tripId, version, seats }` | `trip` |
| `trip.changed` | `{ tripId, version, status, departsAt }` | `trip` |
| `request.changed` | `{ requestId, status }` | `user` |
| `question.asked`, `question.closed` | `{ questionId, type, expiresAt }` | `user` |
| `feed.changed` | `{ tripId, kind: "added" \| "changed" \| "removed" }` | `feed` |
| `location` | `{ lat, lng, at, remainingKm, etaAt }` | `trip`, только участникам |
| `attention.changed`, `sos.created` | | `admin` |

- Событие это сигнал. Если `version` перепрыгнула или связь прерывалась, приложение заново запрашивает поездку.
- Нет WebSocket: опрос раз в 10 секунд, пока экран открыт.

## 7. Страница для близких

`GET /s/{token}` отдаёт простую HTML-страницу: карта, номер машины, откуда и куда, примерное прибытие. Без имён и телефонов. После завершения: «Поездка завершена».
