# Подбор группы и таймеры

Правила и числа: [02-business-rules.md](02-business-rules.md). Блокировки в базе: [04-database.md](04-database.md), раздел 6.

## 1. Главная идея

У каждой заявки есть промежуток, в который пассажиру подходит выезд. Люди попадают в одну машину, если у **всех сразу** есть общее время. Сравнивать нужно со всей группой, а не с одним попутчиком.

| Хочет | Сдвиг | Подходит |
|---|---|---|
| 09:00 | 1 час | 08:00–10:00 |
| 09:30 | 1 час | 08:30–10:30 |
| 10:00 | 1 час | 09:00–11:00 |
| 11:00 | 1 час | 10:00–12:00 |
| **Общее** | | **10:00** |

## 2. Код подбора

Чистые функции без базы и без текущего времени, поэтому их легко проверять. Файл `packages/shared/src/matching.ts`. Время здесь: целые минуты (`Math.floor(date.getTime() / 60000)`).

```ts
export type SeatNo = 1 | 2 | 3 | 4;
export type SeatWish = 'front' | 'back' | 'any' | 'whole_car';
export type Shift = 'exact' | 'min30' | 'min60' | 'any';

export interface Window { start: number; end: number }

export interface Rider {
  id: string;
  createdAt: number;
  wantedAt: number;
  window: Window;
  seatsCount: number;
  wish: SeatWish;
  frontFallback: 'back' | 'wait_front';
  /** Места, которые человек выбрал сам. Их не меняем. */
  lockedSeats?: SeatNo[];
}

export interface Candidate {
  tripId: string;
  window: Window;
  /** Точное время, если уже назначено. */
  departsAt?: number;
  riders: Rider[];
  /** Места, занятые людьми водителя или удерживаемые прямо сейчас. */
  blockedSeats: SeatNo[];
}

export type SeatPlan = Map<string, SeatNo[]>;

const ALL: SeatNo[] = [1, 2, 3, 4];
const SHIFT_MIN: Record<Exclude<Shift, 'any'>, number> = { exact: 0, min30: 30, min60: 60 };

/** Промежуток пассажира. dayStart и dayEnd это границы «Любого» времени. */
export function windowFor(wantedAt: number, shift: Shift, dayStart: number, dayEnd: number): Window {
  if (shift === 'any') return { start: dayStart, end: dayEnd };
  const s = SHIFT_MIN[shift];
  return { start: Math.max(dayStart, wantedAt - s), end: Math.min(dayEnd, wantedAt + s) };
}

export function intersect(a: Window, b: Window): Window | null {
  const start = Math.max(a.start, b.start);
  const end = Math.min(a.end, b.end);
  return start <= end ? { start, end } : null;
}

/**
 * Время выезда внутри общего промежутка, ближе всего к желаниям всех.
 * earliest это «сейчас» + min_lead_min. null: промежуток уже прошёл.
 */
export function pickDeparture(wanted: number[], common: Window, roundTo: number, earliest: number): number | null {
  const w = intersect(common, { start: earliest, end: Infinity });
  if (!w) return null;
  const v = [...wanted].sort((x, y) => x - y);
  const m = v.length >> 1;
  const median = v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
  const clamp = (t: number) => Math.min(w.end, Math.max(w.start, t));
  return clamp(Math.round(clamp(median) / roundTo) * roundTo);
}

function options(r: Rider, free: SeatNo[]): SeatNo[][] {
  if (r.lockedSeats) return r.lockedSeats.every((s) => free.includes(s)) ? [r.lockedSeats] : [];
  if (r.seatsCount === 4 || r.wish === 'whole_car') return free.length === 4 ? [ALL] : [];
  const sets: SeatNo[][] = [];
  const walk = (from: number, picked: SeatNo[]) => {
    if (picked.length === r.seatsCount) { sets.push(picked); return; }
    for (let i = from; i < free.length; i++) walk(i + 1, [...picked, free[i]!]);
  };
  walk(0, []);
  const hasFront = (s: SeatNo[]) => s.includes(1);
  const gaps = (s: SeatNo[]) => s.reduce((n, x, i) => n + (i && (x - s[i - 1]! > 1 || s[i - 1] === 1) ? 1 : 0), 0);
  const cost = (s: SeatNo[]) =>
    (r.wish === 'front' ? (hasFront(s) ? 0 : 10) : hasFront(s) ? 10 : 0) + gaps(s);
  return sets
    .filter((s) => {
      if (r.wish === 'back' && r.seatsCount <= 3) return !hasFront(s);
      if (r.wish === 'front' && r.frontFallback === 'wait_front') return hasFront(s);
      return true;
    })
    .sort((a, b) => cost(a) - cost(b));
}

/**
 * Рассадить всех. Выбранные самими места не трогаем.
 * Раньше создал заявку, раньше получает место спереди.
 */
export function planSeats(riders: Rider[], blocked: SeatNo[]): SeatPlan | null {
  const order = [...riders].sort(
    (a, b) => Number(!!b.lockedSeats) - Number(!!a.lockedSeats) || a.createdAt - b.createdAt,
  );
  const firstForFront = order.find((r) => r.wish === 'front' && !r.lockedSeats);
  const frontIsFree =
    !blocked.includes(1) && !order.some((r) => r.lockedSeats?.includes(1) || r.wish === 'whole_car');
  const place = (i: number, free: SeatNo[]): SeatPlan | null => {
    if (i === order.length) return new Map();
    const r = order[i]!;
    for (const seats of options(r, free)) {
      // место спереди нельзя отдать тому, кто подал заявку позже
      if (r === firstForFront && frontIsFree && !seats.includes(1)) continue;
      const rest = place(i + 1, free.filter((s) => !seats.includes(s)));
      if (rest) return rest.set(r.id, seats);
    }
    return null;
  };
  return place(0, ALL.filter((s) => !blocked.includes(s)));
}

export interface Match { tripId: string; window: Window; seats: SeatPlan; people: number }

/**
 * Лучшая поездка для новой заявки или null, если нужно создать новую.
 * earliest это «сейчас» + min_lead_min, только для поездок без точного времени.
 */
export function chooseTrip(rider: Rider, candidates: Candidate[], earliest: number): Match | null {
  const fits: (Match & { gap: number })[] = [];
  for (const c of candidates) {
    const at = c.departsAt === undefined ? intersect(c.window, { start: earliest, end: Infinity }) : { start: c.departsAt, end: c.departsAt };
    const window = at && intersect(at, rider.window);
    if (!window) continue;
    const seats = planSeats([...c.riders, rider], c.blockedSeats);
    if (!seats) continue;
    const people = c.riders.reduce((n, r) => n + r.seatsCount, 0) + c.blockedSeats.length;
    const nearest = Math.min(window.end, Math.max(window.start, rider.wantedAt));
    fits.push({ tripId: c.tripId, window, seats, people, gap: Math.abs(nearest - rider.wantedAt) });
  }
  fits.sort((a, b) => b.people - a.people || a.gap - b.gap || (a.tripId < b.tripId ? -1 : 1));
  if (!fits[0]) return null;
  const { gap: _gap, ...best } = fits[0];
  return best;
}
```

## 3. Когда запускается подбор

| Событие | Что делаем |
|---|---|
| Новая заявка | `chooseTrip`; нет подходящей: новая поездка `gathering` |
| Водитель выложил свою машину | Подбираем ему заявки из поездок без водителя, показываем «Нашли двоих». Водитель берёт или пропускает каждого |
| Место освободилось | Ищем среди заявок без водителя того, кому подходит |
| Две поездки по 1–2 человека без водителя | Объединяем, если есть общее время, места не спорят и никто не выбирает место прямо сейчас |
| Раз в минуту | Повторный проход по активным дням, на случай пропущенного события |

**Кандидаты:** тот же маршрут и день, статус `gathering`, или есть водитель и свободное место и до выезда не началась посадка. Поездки с водителем и точным временем сравниваются по этому времени.

**В машину с водителем** новая заявка из поиска автоматически сажается, только если это готовая группа, взятая через «Группы». Если водитель собирает машину сам, система показывает ему человека, а решает он (правило `DRV-5`).

**Объединение групп:** проверяем `planSeats` для всех людей обеих групп. Остаётся поездка, созданная раньше. Заявки второй переносятся, вторая получает `cancelled` с событием `merged`. Пассажирам об этом не пишем, если их данные не изменились.

**После любого изменения состава** в той же транзакции:

1. пересчитать `windowStart` и `windowEnd` (пересечение всех);
2. если заняты 4 места, назначить `departsAt` через `pickDeparture` и статус `full`. `earliest` считает сервер: `Clock` + `min_lead_min`;
3. записать `TripEvent` и уведомления;
4. поставить таймеры.

## 4. Две транзакции не меняют один состав

Подбор, закрепление места, взятие водителем, отмена и объединение начинаются с блокировки маршрута и дня:

```sql
SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0)); -- routeId, serviceDate
```

Удержание места на 3 минуты эту блокировку **не берёт**: ему хватает блокировки строк, и нажатие остаётся быстрым.

Внутри транзакции нет запросов наружу: SMS, push и WebSocket уходят после сохранения, из таблицы `Notification` и событий.

## 5. Таймеры

Время действия всегда записано в базе (`holdExpiresAt`, `expiresAt`, `departsAt`). BullMQ только будит обработчик в нужный момент.

- Обработчик заново читает базу и проверяет, что действие ещё нужно. Повторный запуск ничего не ломает.
- Имя задачи постоянное: `ride-confirm-sms-{questionId}`. Одинаковые задачи не дублируются. Двоеточие в имени BullMQ не разрешает.
- Раз в минуту `sweeper` ищет в базе просроченное. Если Redis потерял задачи, опоздание не больше минуты.
- Если `departsAt` изменился, старая задача видит другое время и ничего не делает.

| Задача | Когда | Что делает |
|---|---|---|
| `hold-expire` | конец `seat_hold_sec` | Освобождает место, обновляет экраны |
| `ride-confirm-ask` | выезд − `confirm_before_min` | Спрашивает водителя и пассажиров |
| `ride-confirm-push2` | + `confirm_push2_min` | Повторное уведомление тем, кто молчит |
| `ride-confirm-sms` | + `confirm_sms_min` | SMS тем, кто молчит |
| `ride-confirm-deadline` | + `confirm_deadline_min` | Водитель молчит: отмена. Пассажир молчит: очередь диспетчера |
| `no-driver-alert` | выезд − `no_driver_alert_before_min` | В очередь диспетчера |
| `no-driver-choice` | выезд − `no_driver_choice_before_min` | Вопрос пассажирам: позже, другая машина, отмена |
| `no-match-choice` | конец промежутка − `no_driver_choice_before_min` (срочная: − `urgent_choice_before_min`) | Точного времени нет: вопрос `no_driver_choice` (`NODRV-4`) |
| `no-match-close` | конец промежутка | Точного времени и ответа нет: `cancelled_by_service` |
| `short-trip-ask` | выезд − `confirm_before_min` | 3 из 4: сначала вопрос водителю |
| `time-offer-expire` | + `time_offer_min` | Заявка остаётся в поиске |
| `in-car-expire` | + `in_car_answer_min` | Неявка остаётся |
| `trip-auto-complete` | ожидаемое прибытие + `auto_complete_after_min` | Завершает, сообщает диспетчеру |
| `contacts-hide` | завершение + `contacts_visible_hours` | Скрывает телефоны (проверяется и при каждом ответе API) |
| `docs-expiry` | каждый день в 09:00 | Напоминания по `doc_remind_days`, закрытие новых поездок |
| `sweeper` | раз в минуту | Всё просроченное |

## 6. Вопрос «Вы едете?» по шагам

```
выезд − 2 ч   push водителю и каждому пассажиру, кнопки «Да» и «Нет»
   + 5 мин    push тем, кто молчит
   + 10 мин   SMS тем, кто молчит
   + 15 мин   водитель молчит  → отмена no_answer, группа остаётся, поиск другого
              пассажир молчит  → звонит диспетчер, место за пассажиром
```

- Ответ принимаем, пока вопрос `open`. Первый ответ главный, повторный возвращает тот же результат.
- «Нет» пассажира: место сразу свободно, отмена бесплатная.
- «Нет» водителя ведёт на экран отмены с причиной. До подтверждения отмены поездка за ним, таймер идёт.
- В машине 3 из 4: водитель вместо «Вы едете?» видит «Ехать ли с тремя». Выбор «Еду» считается подтверждением.
- Водитель взял поездку, когда до выезда меньше `confirm_before_min`: вопроса водителю нет, взятие и есть подтверждение. Пассажиры, которые заняли место в это же время, тоже подтверждены.

## 7. Трое из четырёх

```
Водитель ──► «Еду с тремя»          470, выезд подтверждён
        ├──► «Еду, если доплатят»   вопрос пассажирам, 15 минут
        │        все трое «Да»  → доплата закреплена, выезд подтверждён
        │        кто-то «Нет» или молчит → снова вопрос водителю, без этого варианта
        ├──► «Подождать»            новое крайнее время, вопрос тем, кому оно не подходит
        └──► «Отказаться»           группа ищет другого водителя, отмена не засчитывается
```

Если за время вопросов нашёлся четвёртый, все открытые вопросы закрываются (`closed`), доплаты нет, цена обычная.

## 8. Тесты, без которых задача не готова

- Пример из раздела 1 даёт выезд 10:00.
- «Любое» на сегодня в 15:00: выезд не раньше 15:30. Промежуток 08:00–10:00 в 09:50: `pickDeparture` вернёт `null`, а `chooseTrip` такую группу не предложит.
- 09:00 ± 1 час и 11:30 ± 1 час не попадают в одну машину.
- Двое хотят спереди: место у того, кто раньше подал заявку. Второй с «Сяду сзади» сидит сзади, второй с «Ждать спереди» в эту группу не попадает.
- Выбранное самим место не меняется при добавлении и объединении.
- Два места ставятся рядом, если это возможно.
- 100 одновременных удержаний одного места: ровно одно успешно.
- Две заявки на пары мест `{2,3}` и `{3,4}` одновременно: одна получает оба места, вторая ни одного, взаимной блокировки нет.
- Два водителя на одну группу: один получает.
- Один водитель с двух телефонов на две группы в одно время: одна поездка.
- Перезапуск Redis в середине вопроса: SMS и отмена всё равно срабатывают.
