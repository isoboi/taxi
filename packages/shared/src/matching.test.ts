import { describe, expect, it } from 'vitest';
import {
  type Candidate,
  chooseTrip,
  intersect,
  pickDeparture,
  planMerge,
  planSeats,
  type Rider,
  type Shift,
  windowFor,
} from './matching.js';
import type { SeatNo } from './trips.js';
import { toMinutes } from './time.js';

const [dayStart, dayEnd] = [toMinutes('04:00'), toMinutes('20:00')];
const at = toMinutes;
const between = (start: string, end: string) => ({ start: at(start), end: at(end) });

let created = 0;
/** Каждый следующий подал заявку позже предыдущего. */
function rider(id: string, extra: Partial<Rider> & { time?: string; shift?: Shift } = {}): Rider {
  const { time = '09:00', shift = 'min60', ...rest } = extra;
  return {
    id,
    createdAt: ++created,
    wantedAt: at(time),
    window: windowFor(at(time), shift, dayStart, dayEnd),
    seatsCount: 1,
    wish: 'any',
    frontFallback: 'back',
    ...rest,
  };
}
const seatsOf = (riders: Rider[], blocked: SeatNo[] = []) => {
  const plan = planSeats(riders, blocked);
  return plan && Object.fromEntries(plan);
};
const trip = (tripId: string, riders: Rider[], extra: Partial<Candidate> = {}): Candidate => ({
  tripId,
  riders,
  window: riders.reduce((common, { window }) => intersect(common, window) ?? common, {
    start: dayStart,
    end: dayEnd,
  }),
  blockedSeats: [],
  ...extra,
});

describe('время', () => {
  it('TIME-1: сдвиг действует в обе стороны', () => {
    const window = (shift: Shift) => windowFor(at('09:00'), shift, dayStart, dayEnd);
    expect(window('min60')).toEqual(between('08:00', '10:00'));
    expect(window('min30')).toEqual(between('08:30', '09:30'));
    expect(window('exact')).toEqual(between('09:00', '09:00'));
    expect(window('any')).toEqual(between('04:00', '20:00'));
  });

  it('TIME-1: промежуток не выходит за границы дня', () => {
    expect(windowFor(dayStart, 'min60', dayStart, dayEnd)).toEqual(between('04:00', '05:00'));
    expect(windowFor(dayEnd, 'min30', dayStart, dayEnd)).toEqual(between('19:30', '20:00'));
  });

  it('TIME-2: четверо из примера собираются в одну машину, выезд в 10:00', () => {
    const group: Rider[] = [];
    for (const time of ['09:00', '09:30', '10:00', '11:00']) {
      const next = rider(time, { time });
      if (group.length > 0) expect(chooseTrip(next, [trip('t', group)], 0)?.tripId).toBe('t');
      group.push(next);
    }
    const { window } = trip('t', group);
    expect(window).toEqual(between('10:00', '10:00'));
    const wanted = group.map(({ wantedAt }) => wantedAt);
    expect(pickDeparture(wanted, window, 5, 0)).toBe(at('10:00'));
  });

  it('TIME-2: 09:00 и 11:30 со сдвигом 1 час не попадают в одну машину', () => {
    const group = trip('t', [rider('a', { time: '09:00' })]);
    expect(chooseTrip(rider('b', { time: '11:30' }), [group], 0)).toBeNull();
  });

  it('TIME-2: сравниваем со всей группой, а не с одним попутчиком', () => {
    const group = trip('t', [rider('a', { time: '09:00' }), rider('b', { time: '10:30' })]);
    // с b общее время есть, с a нет
    expect(chooseTrip(rider('c', { time: '11:30' }), [group], 0)).toBeNull();
  });

  it('TIME-3: время ближе всего к желаниям всех и круглое', () => {
    const common = between('08:00', '12:00');
    expect(pickDeparture([at('11:00'), at('09:00'), at('09:30')], common, 5, 0)).toBe(at('09:30'));
    expect(pickDeparture([at('09:00'), at('09:33')], common, 5, 0)).toBe(at('09:15'));
  });

  it('TIME-3: «Любое» на сегодня в 15:00, выезд не раньше 15:30', () => {
    const any = between('04:00', '20:00');
    expect(pickDeparture([at('09:00')], any, 5, at('15:30'))).toBe(at('15:30'));
    // ближайшее круглое 15:30 уже слишком рано
    expect(pickDeparture([at('09:00')], any, 5, at('15:31'))).toBe(at('15:35'));
  });

  it('TIME-3: круглого времени в промежутке нет, остаёмся внутри', () => {
    expect(pickDeparture([at('09:00')], between('08:00', '15:33'), 5, at('15:31'))).toBe(
      at('15:31'),
    );
  });

  it('промежуток почти прошёл: времени нет и группу не предлагаем', () => {
    const earliest = at('09:50') + 30;
    expect(pickDeparture([at('09:00')], between('08:00', '10:00'), 5, earliest)).toBeNull();
    const late = rider('b', { time: '10:30' });
    expect(chooseTrip(late, [trip('t', [rider('a')])], earliest)).toBeNull();
  });
});

describe('места', () => {
  it('PRICE-3: «любое» сначала сзади, спереди последним', () => {
    expect(seatsOf(['a', 'b', 'c', 'd'].map((id) => rider(id)))).toEqual({
      a: [2],
      b: [3],
      c: [4],
      d: [1],
    });
  });

  it('SEAT-9: спереди тот, кто раньше подал, второй с «Сяду сзади» сзади', () => {
    const first = rider('первый', { wish: 'front' });
    const second = rider('второй', { wish: 'front' });
    // порядок в списке не важен
    expect(seatsOf([second, first])).toEqual({ первый: [1], второй: [2] });
  });

  it('SEAT-9: второй с «Ждать спереди» в эту группу не попадает', () => {
    const group = trip('t', [rider('a', { wish: 'front' })]);
    const waiting = rider('b', { wish: 'front', frontFallback: 'wait_front' });
    expect(chooseTrip(waiting, [group], 0)).toBeNull();
    expect(chooseTrip(waiting, [trip('t', [rider('a')])], 0)?.seats.get('b')).toEqual([1]);
  });

  it('SEAT-9: место спереди уже занято самим выбором, «Сяду сзади» сидит сзади', () => {
    const riders = [rider('a', { wish: 'front' }), rider('b', { lockedSeats: [1] })];
    expect(seatsOf(riders)).toEqual({ a: [2], b: [1] });
    expect(seatsOf([rider('c', { wish: 'front' })], [1])).toEqual({ c: [2] });
  });

  it('SEAT-10: выбранное самим место не меняется при добавлении и объединении', () => {
    const chosen = rider('сам', { lockedSeats: [2] });
    const other = [rider('a', { wish: 'back' }), rider('b', { wish: 'front' })];
    expect(seatsOf([...other, chosen])).toEqual({ сам: [2], a: [3], b: [1] });
    // в двух группах выбрали одно и то же место: объединить нельзя
    expect(seatsOf([chosen, rider('d', { lockedSeats: [2] })])).toBeNull();
  });

  it('SEAT-10: место по пожеланию уступает тому, кто выбрал сам', () => {
    const wish = rider('a', { wish: 'back' });
    expect(seatsOf([wish])).toEqual({ a: [2] });
    expect(seatsOf([wish, rider('b', { lockedSeats: [2] })])).toEqual({ a: [3], b: [2] });
  });

  it('два места ставятся рядом, если это возможно', () => {
    const single = rider('a');
    const pair = rider('двое', { seatsCount: 2 });
    expect(seatsOf([single, pair])).toEqual({ a: [2], двое: [3, 4] });
    // в центре занято: рядом не выйдет, но спереди дороже
    expect(seatsOf([pair], [3])).toEqual({ двое: [2, 4] });
    expect(seatsOf([pair], [2, 3])).toEqual({ двое: [1, 4] });
    // раннего ради этого вперёд не пересаживаем: его место стало бы дороже
    expect(seatsOf([single, pair], [4])).toEqual({ a: [2], двое: [1, 3] });
  });

  it('SEAT-8: «сзади» спереди не сажаем', () => {
    expect(seatsOf([rider('a', { wish: 'back' })], [2, 3, 4])).toBeNull();
    expect(seatsOf([rider('a', { wish: 'back', seatsCount: 3 })])).toEqual({ a: [2, 3, 4] });
  });

  it('SEAT-8: вся машина только в пустой', () => {
    const whole = rider('a', { wish: 'whole_car', seatsCount: 4 });
    expect(seatsOf([whole])).toEqual({ a: [1, 2, 3, 4] });
    expect(seatsOf([whole], [3])).toBeNull();
    expect(seatsOf([whole, rider('b')])).toBeNull();
  });

  it('раннего пересаживаем, если иначе не поместится следующий', () => {
    const any = rider('a');
    const back = rider('b', { wish: 'back', seatsCount: 3 });
    expect(seatsOf([any, back])).toEqual({ a: [1], b: [2, 3, 4] });
  });

  it('пятый не помещается', () => {
    expect(seatsOf(['a', 'b', 'c', 'd', 'e'].map((id) => rider(id)))).toBeNull();
  });
});

describe('выбор поездки', () => {
  it('сначала где больше людей, потом где время ближе', () => {
    const one = trip('one', [rider('a')]);
    const two = trip('two', [rider('b')], { blockedSeats: [4] });
    expect(chooseTrip(rider('n'), [one, two], 0)).toMatchObject({ tripId: 'two', people: 2 });

    const far = trip('far', [rider('c', { time: '10:30' })]);
    expect(chooseTrip(rider('n'), [far, one], 0)?.tripId).toBe('one');
  });

  it('при полном равенстве ответ не зависит от порядка', () => {
    const trips = [trip('b', [rider('x')]), trip('a', [rider('y')])];
    expect(chooseTrip(rider('n'), trips, 0)?.tripId).toBe('a');
    expect(chooseTrip(rider('n'), trips.reverse(), 0)?.tripId).toBe('a');
  });

  it('точное время уже назначено: сравниваем с ним, min_lead_min не мешает', () => {
    const car = trip('t', [], { departsAt: at('09:30') });
    expect(chooseTrip(rider('a'), [car], at('09:45'))?.window).toEqual(between('09:30', '09:30'));
    expect(chooseTrip(rider('b', { shift: 'exact' }), [car], 0)).toBeNull();
  });

  it('подходящих нет: null, нужна новая поездка', () => {
    expect(chooseTrip(rider('a'), [], 0)).toBeNull();
  });
});

describe('объединение', () => {
  const group = (tripId: string, riders: Rider[], extra: Partial<Candidate> = {}): Candidate => {
    const windows = riders.map(({ window }) => window);
    return {
      tripId,
      riders,
      blockedSeats: [],
      window: {
        start: Math.max(...windows.map(({ start }) => start)),
        end: Math.min(...windows.map(({ end }) => end)),
      },
      ...extra,
    };
  };

  it('TIME-2: у всех есть общее время и хватает мест', () => {
    const a = group('a', [rider('1'), rider('2')]);
    expect(planMerge(a, group('b', [rider('3', { time: '10:00' })]), 0)?.size).toBe(3);
    expect(planMerge(a, group('b', [rider('3', { time: '11:30' })]), 0)).toBeNull();
    expect(planMerge(a, group('b', [rider('3', { seatsCount: 3 })]), 0)).toBeNull();
    // общее время уже прошло
    expect(planMerge(a, group('b', [rider('3')]), at('10:01'))).toBeNull();
  });

  it('SEAT-10: оба сами выбрали одно и то же место, группы не объединяем', () => {
    const a = group('a', [rider('1', { lockedSeats: [2] })]);
    expect(planMerge(a, group('b', [rider('2', { lockedSeats: [2] })]), 0)).toBeNull();
    const seats = planMerge(a, group('b', [rider('2', { lockedSeats: [3] })]), 0);
    expect(seats && Object.fromEntries(seats)).toEqual({ 1: [2], 2: [3] });
  });

  it('TIME-11: сообщённое время не меняем', () => {
    const fixed = (tripId: string, time: string) =>
      group(tripId, [rider(tripId)], { departsAt: at(time) });
    expect(planMerge(fixed('a', '09:30'), group('b', [rider('1')]), 0)).not.toBeNull();
    expect(
      planMerge(fixed('a', '09:30'), group('b', [rider('1', { time: '11:00' })]), 0),
    ).toBeNull();
    expect(planMerge(fixed('a', '09:30'), fixed('b', '09:30'), 0)).not.toBeNull();
    expect(planMerge(fixed('a', '09:30'), fixed('b', '09:00'), 0)).toBeNull();
    expect(planMerge(group('a', [rider('1')]), fixed('b', '09:00'), 0)).toBeNull();
  });
});

it('SEAT-10: при равном выборе человек остаётся на своём месте', () => {
  const plan = planSeats([rider('1', { currentSeats: [4] }), rider('2')], []);
  expect(plan?.get('1')).toEqual([4]);
});
