# API

REST для действий, WebSocket для обновлений. Схемы запросов и ответов лежат в `packages/shared` (Zod), типы для сервера, приложений и админки выводятся из них. Этот файл описывает договорённости и список методов.

## 1. Общие правила

- Адрес: `/v1/...` для приложений, `/v1/admin/...` для админки.
- `GET /health` без версии и входа: `{ "status": "ok" }`. Для Docker и наблюдения. Не отвечает база или Redis: `503`, что именно, видно в журнале.
- Формат JSON, поля в `camelCase`.
- Время: ISO 8601 с поясом (`2026-12-26T10:00:00+05:00`). День: `2026-12-26`.
- Деньги: целые дирамы.
- Вход: `Authorization: Bearer <access>`. Access живёт `access_ttl_min`, refresh `refresh_ttl_days` и меняется при каждом обновлении. Вход нужен всем методам, кроме помеченных «без входа».
- Заголовок `X-App: passenger` или `driver` и `X-App-Version`. Слишком старая версия получает `426 UPDATE_REQUIRED`, нужная в `details.minVersion`. `GET /config` и `POST /sos` работают у любой. Без `X-App` версию не проверяем.
- `Accept-Language: ru` или `tg`.
- Все методы, которые что-то меняют, принимают `Idempotency-Key` (UUID). Ключ повторяют, только пока ответ не получен: после ответа то же действие идёт с новым ключом. Для занятия места, взятия поездки, посадки, выезда, завершения и пополнения он **обязателен**. Повтор с тем же ключом возвращает прежний ответ, с тем же ключом и другим телом `409 IDEMPOTENCY_MISMATCH`. После ошибки ключ свободен, запрос можно повторить. Методы до входа ключ не принимают: там работает ограничение частоты.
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
| `REQUEST_TAKEN` | 409 | Заявки больше нет в списке | «Этого пассажира уже нет в заявках», обновить список |
| `TRIP_CHANGED` | 409 | Состав изменился, пока водитель смотрел | Показать новый состав |
| `TRIP_TIME_CHANGED` | 409 | `TIME-12` | Показать новое время, `details.window`, `details.departsAt`. Согласен: повторить с новым `seenTime` и новым ключом |
| `TRIP_CLOSED` | 409 | `SEAT-15` | Другие машины |
| `TIME_CONFLICT` | 409 | `TIME-9`, `DRV-9` | Когда занято: у пассажира `details.busy: { start, end }`, у водителя `details.freeFrom` |
| `TIME_PASSED` | 409 | `min_lead_min`, `TIME-13` | На это время машину уже не собрать, выбрать другое |
| `TOO_MANY_REQUESTS_ACTIVE` | 409 | `TIME-9` | Открыть «Мои поездки» |
| `QUESTION_CLOSED` | 409 | Вопрос уже закрыт | Показать текущее состояние |
| `PASSENGER_RESTRICTED` | 403 | `CANC-6` | «Позвоните диспетчеру». `details.until`: когда неявок станет меньше |
| `DRIVER_NOT_APPROVED` | 403 | `DRV-1` | Экран документов |
| `DRIVER_BLOCKED` | 403 | `CANC-8` | Экран блокировки, `details.until` |
| `DOCUMENT_EXPIRED` | 403 | `DOC-1`, `DOC-7` (тогда `details.date`) | Экран документов |
| `DOCUMENTS_CHANGED` | 409 | Водитель прислал другое, пока модератор смотрел, или решать уже нечего | Админка: загрузить анкету заново |
| `ACCOUNT_IN_USE` | 409 | `REG-5` | Почему нельзя удалить, `details.reason`: `trip`, `sos`, `debt`, `balance` |
| `LOW_BALANCE` | 409 | `COM-7` | Экран баланса, `details.need`, `details.balance` |
| `TOO_EARLY` | 409 | `BOARD-1`, `BOARD-3` | `details.minutes`: через сколько минут можно |
| `IDEMPOTENCY_MISMATCH` | 409 | Ключ уже использован для другого запроса | «Попробуйте ещё раз» с новым ключом |
| `OTP_INVALID`, `OTP_EXPIRED` | 400 | Код неверный. Код вышел, использован или кончились попытки | Ввести ещё раз, `details.attemptsLeft`. Получить новый |
| `LOGIN_INVALID` | 400 | Сотрудник: неверный логин, пароль или код. Что именно, не говорим | Ввести ещё раз. На пятый раз `RATE_LIMITED` (`STAFF-1`) |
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
| `DELETE /me` | → `204`. Удаление аккаунта сразу в обоих приложениях, `REG-5`. Нельзя: `ACCOUNT_IN_USE`. Без `Idempotency-Key`: повтор получит `UNAUTHORIZED`, значит уже удалён |
| `PUT /me/device` | `{ pushToken, platform, pushEnabled }` → `204`. Адрес Expo этого телефона, один на вход. Нет разрешения: `pushToken: null`, `pushEnabled: false`. После выхода адрес удаляется |
| `GET /config` | Без входа. Настройки для экранов, телефон диспетчера, экстренные номера. Поля в `packages/shared/src/settings.ts`. `mapStyleUrl`: адрес карты из `MAP_STYLE_URL` или `null`. `minVersionPassenger`, `minVersionDriver`: с какой версии приложение работает |

## 3. Пассажир

| Метод | Что делает |
|---|---|
| `GET /catalog/routes` | Маршруты, цены за место, города и действующие места встречи, названия сразу на двух языках. Закрытый маршрут или город и город без места встречи не отдаём |
| `GET /trips/search?routeId&date&time&shift&seats` | Подходящие машины и группы → `{ now, items }`. `outside=true`: машины позже промежутка (`TIME-16`) |
| `GET /trips/now?routeId&seats` | «Сейчас» (`TIME-15`): `{ now, items }`, `now` это часы сервера |
| `GET /trips/{id}` | Для показа перед выбором места. В поездку сесть уже нельзя и человек не в ней: `NOT_FOUND` |
| `POST /trips/{id}/hold` | `{ seats: [4] }` → `{ now, expiresAt, seats }`, `seats` это все 4 места. Новый вызов заменяет прошлый выбор, и в другой машине тоже (`SEAT-14`) |
| `DELETE /trips/{id}/hold` | Отпустить → `204` |
| `POST /trips/{id}/take` | `{ seats, seenTime: { start, end }, search?: { time, shift }, rider?: { name, phone }, replaces? }` → `{ requestId, status, price, trip }`. `replaces`: своя заявка без водителя на тот же день, она закроется («Другая машина», `NODRV-2`). У неё уже есть водитель: `TRIP_CHANGED` |
| `POST /requests` | Своя или срочная заявка → заявка |
| `GET /requests?scope=active\|past` | «Мои поездки»: впереди от старых заявок к новым, прошлые наоборот |
| `GET /requests/{id}` | Всё для экранов 5 и 6. `car`: номер машины и телефон водителя, `null`: водителя нет или заявка отменена. Телефон `null`, когда вышел срок `SAFE-3` |
| `PATCH /requests/{id}/time` | «Изменить время», `TIME-10`. `{ time, shift }` → заявка. Водитель уже есть: `TRIP_CHANGED` |
| `GET /requests/{id}/cancel-preview` | `{ isFree, reason, noShowCount }`, показать до отмены. `noShowCount`: сколько неявок уже есть, без этой. `reason`: `no_driver`, `early`, `question`, `urgent`, `driver_found`, `late` |
| `POST /requests/{id}/cancel` | `{ acceptNoShow? }` → заявка. Отмена уже не бесплатна, а `acceptNoShow` не `true`: `TRIP_CHANGED`, нужно показать предупреждение заново. Повторная отмена отвечает так же |
| `POST /requests/{id}/agree-short` | «Выехать втроём», `SHORT-5`. `{ agree }` → заявка, `false`: передумал. Водитель уже есть или занято не три места: `TRIP_CHANGED`. Показывать ли кнопку и сумму, говорит `short` в заявке |
| `GET /questions`, `GET /questions/{id}` | На что ответить сейчас и один вопрос для экрана: `options` это ответы, которые примет сервер, `price` и `surchargePrice` суммы, `others` ответы попутчиков без имён |
| `POST /questions/{id}/answer` | `{ answer }` → `{ id, answer }`, ответ на любой вопрос. Повторный ответ возвращает первый. Срок вышел, вопрос закрыт или поездка изменилась: `QUESTION_CLOSED`. «Вы едете?»: пассажир `yes` или `no`, водитель только `yes`, отказывается он через `/driver/trips/{id}/cancel` (`CANC-20`). «Ехать ли с тремя?»: `go`, `surcharge`, `wait_30`, `wait_60` (минуты из `short_wait_min`), `refuse`. Доплата, ожидание и другое время: `yes` или `no`. «Водителя пока нет»: `later` или `cancel`, а для «Другой машины» `alternatives` в вопросе и `take` с `replaces` |
| `POST /questions/{id}/answer-by-key` | Без входа. `{ key, answer }` → `{ id, answer }`, кнопка в уведомлении. `key` приходит в самом уведомлении, подходит только к этому вопросу. Чужой ключ: `FORBIDDEN`, остальное как у `/answer` |
| `GET /trips/{id}/track?line=` | Где машина и когда приедем (`SAFE-5`), для экрана 8. `position`: последнее место и время, `null` до «Едем» и после завершения. `line=true`: добавить линию дороги, её хватит спросить один раз. Не едет в этой машине: `NOT_FOUND` |
| `POST /trips/{id}/share` | → `{ url }`, у всех попутчиков одинаковая (`SAFE-6`). Водителя нет: `TRIP_CHANGED`. Поездка закончилась: `TRIP_CLOSED` |
| `POST /trips/{id}/reviews` | `{ stars, tags?, comment? }` → 204, оценка водителю. `tags`: `careful`, `on_time`, `clean_car`, `polite`. Вторая оценка первую не меняет (`REV-5`). Не завершена: `TRIP_CHANGED`, прошло `review_days`: `TRIP_CLOSED`. Показывать ли звёзды, говорит `canReview` в заявке |
| `POST /trips/{id}/complaints` | `{ text }` → `{ id }`, и водителю тоже (`REV-6`). Тот же текст ещё раз: прежняя жалоба |
| `POST /sos` | `{ tripId?, lat?, lng? }` → `{ id }`, и водителю тоже. Непонятное место или чужая поездка не ошибка: сигнал всё равно принят (`SAFE-7`). Нет ответа: отправлять снова, второго случая не будет |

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
| `GET /driver/group-notices` | `{ mutedRouteIds }`: о группах каких маршрутов водитель просил не писать (`DRV-18`) |
| `PUT /driver/group-notices/{routeId}` | `{ isOn }` → то же. Повтор ничего не меняет |
| `GET /driver/me` | Анкета (`driverViewSchema`): статус, причина, все шесть документов, машина, `hasQr`, `blockedUntil`, `closedBy` (что мешает брать поездки, `null`: ничего). Баланс добавит этап 6 |
| `POST /driver/documents` | `multipart`: файл `file` до 10 МБ, `type`, `number?`, `expiresAt` (`DOC-3`) → анкета |
| `GET /driver/documents/{id}/file` | Свой снимок, JPEG |
| `PUT /driver/vehicle` | `{ plate, model, color }` → анкета (`DOC-4`). Номер занят: `VALIDATION`, поле `plate`, код `taken` |
| `GET, PUT, DELETE /driver/qr` | Картинка QR: посмотреть, загрузить (`multipart`, `file`), удалить |
| `POST /driver/submit` | Отправить на проверку → анкета. Чего не хватает: `VALIDATION`, поля `documents.passport`, `vehicle`, коды `missing`, `expired`, `needs_photo`, `rejected` |
| `GET /driver/groups?routeId&date` | Вкладка «Группы» (`groupsResultSchema`), ближайшие сверху. Нет допуска: та же ошибка, что при взятии |
| `GET /driver/groups/{tripId}` | Состав (`groupViewSchema`): места, цены, рейтинг, комиссия, сколько получит. Без имён и телефонов |
| `POST /driver/groups/{tripId}/accept` | `{ version, departsAt }`, что было на экране → взятая поездка. Изменилось: `TRIP_CHANGED` (`DRV-14`). Людей мало или время вышло: `TRIP_CLOSED`. Сам в группе: `FORBIDDEN` |
| `GET /driver/requests?routeId&date` | Вкладка «Заявки» (`waitingRidersSchema`), ближайшие сверху. `tripId`: своя машина, куда человек сядет, `null`: взятие создаст новую. `freeFrom`: взять нельзя, `DRV-9` |
| `POST /driver/requests/{id}/accept` | `{ tripId, departsAt, price }`, что было на экране → `driverTripSchema`. Изменилось: `TRIP_CHANGED`. Взял другой, отменил или стало трое: `REQUEST_TAKEN`. Время вышло: `TRIP_CLOSED`. Своя заявка: `FORBIDDEN` |
| `POST /driver/trips` | «Свои пассажиры» (`createCarSchema`): `{ routeId, date, time, wait, ownSeats }` → поездка. `wait`: `none`, `min30`, `min60`, `until_full`. Поздно: `TIME_PASSED`, другая поездка: `TIME_CONFLICT` |
| `POST /driver/trips/{id}/withdraw` | Снять свою машину без пассажиров (`DRV-19`) → 204. Кто-то уже сел: `TRIP_CHANGED` |
| `GET /driver/trips?scope=active\|past&cursor&limit` | Свои поездки. Активные: ближайшие сверху, прошлые: последние сверху |
| `GET /driver/trips/{id}` | После взятия (`driverTripSchema`): имена, телефоны, места, деньги. `ownSeats`: места своих людей, в `people` и `money` их нет |
| `PATCH /driver/trips/{id}/time` | `{ departsAt }` → поездка, `DRV-11`. Пределы и шаг в поле `timeRange`, `null`: менять нельзя. Вне пределов: `TRIP_CHANGED`. Другая поездка: `TIME_CONFLICT` |
| `GET /driver/trips/{id}/offers` | «Нашли ещё»: кто из ждущих поместится в эту машину. Ответ как у «Заявок». Взять: `POST /driver/requests/{id}/accept` |
| `POST /driver/trips/{id}/offers/{requestId}/skip` | Пропустить (`DRV-17`) → оставшиеся предложения |
| `GET /driver/trips/{id}/cancel-preview` | `{ number, blockedUntil }`: какая это будет отмена по счёту и до какого времени закроются новые поездки. `number: null`: в счёт не идёт: пассажиров нет или открыт вопрос «Ехать ли с тремя?» (`CANC-13`) |
| `POST /driver/trips/{id}/cancel` | `{ reason, comment? }` → то же, что `cancel-preview`. Выезд прошёл: `TRIP_CLOSED` |
| `GET /driver/cancellations` | Отмены, которые сейчас в счёте, с причинами. Для экрана блокировки |
| `POST /driver/trips/{id}/arrived` | `{ at }`. «Подъехал», открывает посадку. Раньше `arriveBeforeMin` до выезда: `TOO_EARLY` |
| `POST /driver/trips/{id}/board` | `{ requestId, seats, at }`, `seats`: сколько человек пришло (`BOARD-6`). После «Не пришёл» тоже можно: неявка снимается |
| `POST /driver/trips/{id}/no-show` | `{ requestId, at }`. Раньше `board_wait_min` после выезда: `TOO_EARLY`. Не пришёл никто: поездка в ответе `cancelled` (`BOARD-10`) |
| `POST /driver/trips/{id}/extra-passenger` | `{ requestId, seatNo, at }`, `BOARD-5`. Место свободно или его хозяин не пришёл, иначе `SEAT_TAKEN` |
| `POST /driver/trips/{id}/start` | `{ at }`. Отмечены не все: `TRIP_CHANGED` |
| `POST /driver/trips/{id}/locations` | `{ points: [{ lat, lng, at }] }`, до 500 точек → `204`. Повтор не задваивает, после завершения тоже можно. «Едем» ещё не дошло: `TRIP_CHANGED`, прислать снова после него. Отменена: `TRIP_CLOSED` |
| `POST /driver/trips/{id}/complete` | `{ at, payments: [{ requestId, method }] }`, `method`: `cash`, `qr` |
| `POST /driver/trips/{id}/reviews` | `{ allGood: true }` или `{ riders: [{ requestId, stars, comment? }] }` → 204 (`REV-4`). Ошибки как у оценки водителя. Кого ещё можно оценить, говорит `canReview` у пассажира в поездке |
| `GET /driver/balance` | `?cursor=&limit=` → остаток и история, новые сверху (`driverBalanceSchema`). При ставке 0% ответ `{ enabled: false }` (`COM-6`) |

`at` это время на телефоне. Действия без сети приходят позже, сервер хранит и время телефона, и время получения (`BOARD-9`).

Все методы от `arrived` до `complete` отвечают взятой поездкой. Уже сделанное не ошибка: ответ покажет поездку как есть. Поездка закрыта: `TRIP_CLOSED`. Не по порядку: `TRIP_CHANGED`. После автозавершения `complete` ещё запишет оплату (`BOARD-11`). Телефон пассажира `null`, когда вышел срок `SAFE-3`.

Деньги водителя: `money: { passengers, commissionRate, commission, driver }`. Ставка в сотых долях процента, 800 это 8%. Список групп обновляется по событию `cars.changed`.

Причины отмены: `vehicle_problem`, `illness`, `plans_changed`, `other`.

**Документы водителя.** Снимок: JPEG, PNG или WebP. HEIC с iPhone приложение само сохраняет в JPEG. Внутри не картинка: `VALIDATION`, поле `file`. Больше 10 МБ: тот же код, HTTP 413. `closedBy` проверяется при каждом взятии поездки: `DriversService.requireOpen`. `hasValid`: прежний документ ещё действует, хотя новый на проверке (`DOC-2`). Пока анкета на проверке или водителю отказали, изменения получают `FORBIDDEN` (`DOC-5`).

## 5. Админка

Вход в cookie (`HttpOnly`, `SameSite=Strict`), живёт `staff_session_hours`. Админка и сервер стоят на одном адресе (`/v1`), поэтому браузер прикладывает cookie сам. Изменения принимаем только с адреса `ADMIN_URL` (заголовок `Origin`), иначе `FORBIDDEN`.

| Метод входа | |
|---|---|
| `POST /admin/auth/login` | `{ login, password }`. Ответ всех шагов: `{ staff, next, expiresAt }` |
| `POST /admin/auth/password` | `{ password, newPassword }`. При первом входе и по желанию. Остальные входы закрываются |
| `POST /admin/auth/totp/setup` | `{ secret, uri }`: из `uri` админка рисует QR. Каждый вызов даёт новый секрет |
| `POST /admin/auth/totp` | `{ code }`. Подключает код и завершает вход |
| `GET /admin/auth/me` | Кто вошёл и что осталось |
| `POST /admin/auth/logout` | |
| `POST /admin/live` | все. `{ token }`: пропуск в WebSocket на минуту, раздел 6 |

`next` говорит, какой экран показать: `password`, `totp_setup`, `totp` или `null` (вошёл). До `null` остальные методы отвечают `UNAUTHORIZED`. На каждый шаг до кода есть полчаса.

| Метод | Права |
|---|---|
| `GET /admin/summary` | все. `summarySchema`: сегодня и завтра, четыре числа (`ATT-3`) |
| `GET /admin/attention` | все. `passenger_silent`: промолчал на «Вы едете?». `no_driver`: нужен водитель, срочные сразу (`NODRV-1`, `NODRV-3`). `driver_document`: в день поездки документ водителя уже не действует (`DOC-1`), какой именно, не пишем. `passenger_waiting`: не видит машину. `in_car_dispute`: говорит, что в машине, а отмечен «Не пришёл» (`BOARD-4`). `trip_not_completed`: не завершена вовремя (`BOARD-11`). У каждого `id` и `assignee`. `sos`: всегда сверху, место, машина и кто нажал, без поездки её поля `null` (`SAFE-1`) |
| `POST /admin/attention/{type}/{id}/take`, `DELETE …/take` | диспетчер, админ. «Беру»: ответ `{ assignee }`, успел другой: в ответе он. «Отпустить»: 204, чужой случай `FORBIDDEN` (`ATT-2`) |
| `POST /admin/requests/search` | диспетчер, админ. `staffSearchSchema`: маршрут, день, время, сдвиг, места, можно телефон. Ответ: `items` на это время, `later` позже (`TIME-16`), с именами пассажиров. `passenger`: имя в аккаунте и `restrictedUntil` (`CALL-2`) |
| `POST /admin/requests` | диспетчер, админ. `Idempotency-Key` обязателен. `car: 'trip'`: места уже держит этот сотрудник, ошибки как у `take`. `car: 'new'`: как `POST /requests` (`CALL-5`). Ответ: места, сумма, время, сколько людей в машине. SMS уходит сама |
| `POST /admin/trips/{id}/hold`, `DELETE /admin/trips/{id}/hold` | диспетчер, админ. Место держит сотрудник, ответы как у `/trips/{id}/hold` |
| `POST /admin/trips/search` | все. `{ search?, date?, routeId?, status?, cursor?, limit? }`. `search`: телефон пассажира или водителя (от трёх цифр) или номер машины. POST, чтобы телефон не попал в адрес. Поздние дни сверху |
| `GET /admin/trips/{id}` | все. Карточка: `adminTripSchema`. Состав вместе с отменившими, история, вопросы, уведомления и дошли ли они. Что ещё можно сделать, говорят `canAssign`, `canCancel` и `canRelease` у человека. `plannedAt`: когда поедет, если назначить водителя сейчас |
| `POST /admin/trips/{id}/assign-driver` | диспетчер, админ. `{ driverId, currentDriverId, reason? }` → 204 (`NODRV-6`). `currentDriverId`: кто за рулём на экране, `null`: никого. Успел смениться: `TRIP_CHANGED`. Ошибки как у взятия группы, `FORBIDDEN`: водитель сам записан в эту поездку |
| `POST /admin/trips/{id}/cancel` | диспетчер, админ. `{ reason }` → 204 (`CANC-22`). Уже едут: `TRIP_CLOSED` |
| `POST /admin/questions/{id}/answer` | диспетчер, админ. `{ answer: yes \| no \| keep }`, `CONF-7`. `keep`: не дозвонились, место оставляем. Можно и после срока. У «не вижу машину» другие ответы: `no` неявка, `excused` не засчитывать (`BOARD-12`) |
| `POST /admin/requests/{id}/release` | диспетчер, админ. `{ reason }` → 204: освободить место (`CANC-22`). Уже едут: `TRIP_CLOSED` |
| `POST /admin/no-shows/{id}/remove` | диспетчер, админ. `{ reason }` → 204, `CANC-14`. `id` покажет карточка поездки |
| `GET /admin/drivers?status=&search=`, `GET /admin/drivers/{id}` | все. `status=waiting`: есть что решать, давние сверху. `status=low_rating`: рейтинг ниже порога (`REV-3`). Диспетчеру `documents: null` |
| `POST /admin/drivers/{id}/decision` | модератор, админ. `driverDecisionSchema`: `approve`, `needs_photo` или `reject`, плюс что было на экране |
| `POST /admin/drivers/{id}/reopen` | диспетчер, админ. Разрешить подать документы снова (`DOC-5`) |
| `GET /admin/files/{key}` | модератор, админ. Каждый просмотр в журнал |
| `POST /admin/users/search` | диспетчер, админ. `{ phone }` → `{ user }` или `null`. `keepReason`: почему удалить пока нельзя |
| `DELETE /admin/users/{id}` | диспетчер, админ. `{ reason }` → 204. Удаление аккаунта по звонку, `REG-5`. Запись в журнал |
| `GET /admin/blocks` | все. `blocksSchema`: заблокированные и те, у кого осталась одна отмена, с историей |
| `POST /admin/blocks/{id}/lift` | админ, `{ reason }` → 204. Счёт отмен начинается заново |
| `GET,POST /admin/cities`, `PATCH /admin/cities/{id}` | читают все, меняет админ. `{ name: { ru, tg } }`, при изменении ещё `isActive`. Для выключения обязательна `reason` (`MEET-4`) |
| `GET,POST /admin/routes`, `PATCH /admin/routes/{id}` | читают все, меняет админ. Города, `priceBack`, `priceFront`, `surcharge` в дирамах, `distanceKm`, `durationMin`, `polyline`. Города потом не меняются. Такой маршрут уже есть: `VALIDATION`, поле `toCityId`, код `taken`. Выключить только с `reason` |
| `GET,POST /admin/meeting-places`, `PATCH /admin/meeting-places/{id}` | читают все, меняет админ. В списке и прежние места, действующее отмечено `isCurrent`. Новое закрывает прежнее (`MEET-2`). `PATCH` меняет только `name` (`MEET-3`) |
| `GET,POST /admin/commission-rules` | админ. `createCommissionRuleSchema`: `scope`, `rate`, `startsOn` и для кого. Рано: `VALIDATION`, поле `startsOn`, код `too_early`. Больше 0% (`COM-9`): поле `rate`, код `topup_required` |
| `GET /admin/ledger?driverId=&type=&cursor=&limit=` | админ. Новые сверху. С `driverId` ещё остаток водителя |
| `POST /admin/ledger/correction` | админ, `Idempotency-Key` обязателен. `{ driverId, amount, comment }`, сумма в дирамах со знаком |
| `GET /admin/sos?status=&cursor=&limit=` | все. Новые сверху, `status`: `open`, `in_work`, `resolved`. Взять и отпустить: `/admin/attention/sos/{id}/take` |
| `PATCH /admin/sos/{id}` | диспетчер, админ. `{ resolution }`: решён, текст обязателен. Уже решён: в ответе первое решение |
| `GET /admin/complaints?status=&cursor=&limit=` | все. Как у SOS |
| `PATCH /admin/complaints/{id}` | диспетчер, админ. `{ status: 'in_work' }` взять, `{ status: 'open' }` отпустить (`ATT-2`), `{ status: 'resolved', resolution }` решить |
| `GET,PATCH /admin/settings` | админ |
| `GET,POST,PATCH /admin/staff`, `POST /admin/staff/{id}/reset` | админ. Для выключения и сброса обязательна `reason`, она в журнале. Временный пароль приходит один раз, `Idempotency-Key` не принимаем: он сохранил бы пароль |
| `GET /admin/audit?staffId=&action=&entity=&entityId=&from=&to=` | админ |

## 6. WebSocket

Socket.IO, путь `/socket.io`, только транспорт `websocket`. Вход тем же access-токеном: `auth: { token }`. Отказ: `UNAUTHORIZED` (продлить вход и подключиться снова) или `INTERNAL`. После выхода из аккаунта сервер сразу рвёт связь.

**Событие это только сигнал: внутри одни номера.** Подробности приложение запрашивает обычным запросом. Так «моё место» у каждого своё, а данные попутчиков через событие уйти не могут (`SEAT-12`, A-17). Поэтому `version` в событии нет: на любое событие приложение запрашивает данные заново.

Подписка: `watch` с телом из таблицы, ответ `true` или `false` (нельзя). `unwatch` с тем же телом отменяет. Схемы в `packages/shared/src/live.ts`.

| Комната | Тело `watch` | Кто может войти |
|---|---|---|
| `user:{id}` | не нужно, входит сам | сам пользователь |
| `trip:{id}` | `{ kind: "trip", tripId }` | те, кому поездку отдаёт `GET /trips/{id}`: участники, а пока в машину можно сесть, любой вошедший |
| `cars:{routeId}:{date}` | `{ kind: "cars", routeId, date }` | любой вошедший |

**Сотрудники.** Cookie админки сюда не доходит, поэтому перед каждым подключением админка берёт пропуск: `POST /admin/live`. Дальше так же: `auth: { token }`. `watch` сотруднику недоступен, в комнату `staff` он входит сам. Вышел, сменил пароль, вход сбросили или выключили: сервер рвёт связь, с действующим входом админка подключается снова.

| Событие | Данные | Куда | Когда |
|---|---|---|---|
| `trip.changed` | `{ tripId }` | `trip` | место держат, отпустили, заняли, изменилась группа, время или статус |
| `cars.changed` | `{ routeId, date }` | `cars` | то же самое с любой поездкой этого дня |
| `request.changed` | `{ requestId }` | `user` | то же самое с поездкой, где едет эта заявка |
| `sos.created` | `{ id }` | `staff` | нажали SOS (`SAFE-1`) |
| `attention.changed` | `{}` | `staff` | SOS нажали ещё раз, пришла жалоба, случай взяли, отпустили или решили, сотрудник записал ответ. Остальные случаи находит опрос |

- Событие уходит после сохранения. Действие не удалось: события нет.
- После подключения и после каждого ответа `true` приложение запрашивает данные заново: пока связи не было, перемены прошли мимо.
- Нет WebSocket: опрос раз в 10 секунд, пока экран открыт. Есть: раз в 30 секунд, на случай если событие потерялось или `worker` не работает. О конце удержания (`SEAT-2`) сообщает `worker`.
- Сервера передают события друг другу через Redis. Redis не отвечает: события получают те, кто подключён к тому же серверу, остальные обновятся опросом.
- Новый код, который меняет поездку, открывает транзакцию через `LiveService.transaction` или `IdempotencyService.run`. Из обычной `$transaction` события не уйдут.

Добавим вместе с экранами, которые их слушают: `question.asked`, `question.closed`, лента водителей `feed`, `location` (отдельная комната только для участников: в `trip` могут остаться посторонние, которые открыли её до выезда).

## 7. Страница для близких

`GET /s/{token}` отдаёт простую HTML-страницу: карта, номер машины, откуда и куда, примерное прибытие. Без имён и телефонов. После завершения: «Поездка завершена».

- Адрес без `/v1`, на домене API. `?l=tg`: по-таджикски. Ссылки нет: та же страница с «Ссылка не работает» и статусом 404.
- Текст пишет сервер: `apps/api/src/modules/tracking/share-page.ts`. Карта и обновление раз в 30 секунд: `apps/api/assets/share/share.js`, без сборки. Он берёт ту же страницу с `?refresh=1` и меняет блок `#info`.
- `maplibre-gl` отдаём сами с `/s/assets/`. Чужие скрипты запрещены (`Content-Security-Policy`), кусочки карты приходят с адреса из `MAP_STYLE_URL`. Карта не открылась: остальное видно.
