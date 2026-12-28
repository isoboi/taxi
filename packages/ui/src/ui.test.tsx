import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Button } from './button';
import { CodeField, formatPhone, phoneDigits, PhoneField } from './fields';
import { Gallery } from './gallery';
import { type Seat, SeatMap, SeatMini } from './seats';
import { UiProvider } from './theme';
import { Countdown, formatLeft, TimeScale } from './trip';

const show = (element: ReactElement) =>
  render(
    <UiProvider theme="passenger" language="ru">
      {element}
    </UiProvider>,
  );

describe('Button', () => {
  it('пока ждём ответ, второе нажатие не проходит, потом кнопка снова работает', async () => {
    let finish = () => {};
    const onPress = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    await show(<Button label="Занять место" onPress={onPress} />);
    const button = screen.getByRole('button', { name: /Занять место/ });
    await fireEvent.press(button);
    expect(screen.getByText('Отправляем…')).toBeTruthy();
    expect(button).toBeBusy();
    await fireEvent.press(button);
    expect(onPress).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(screen.getByText('Занять место')).toBeTruthy();
    await fireEvent.press(button);
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  it('недоступная не нажимается', async () => {
    const onPress = jest.fn();
    await show(<Button label="Найти" disabled onPress={onPress} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Найти' }));
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('SeatMap', () => {
  const seats: Seat[] = [
    { seatNo: 1, status: 'own', price: '170 сомони' },
    { seatNo: 2, status: 'taken', price: '150 сомони' },
    { seatNo: 3, status: 'held', price: '150 сомони' },
    { seatNo: 4, status: 'free', price: '150 сомони' },
  ];

  it('SEAT-1, SEAT-2: диктор называет место и состояние, нажать можно свободное и своё', async () => {
    const onPress = jest.fn();
    await show(<SeatMap seats={seats} onPress={onPress} />);
    for (const name of [
      'Спереди, моё, 170 сомони',
      'Сзади слева, занято',
      'Сзади в центре, выбирают, 150 сомони',
      'Сзади справа, свободно, 150 сомони',
    ])
      await fireEvent.press(screen.getByRole('button', { name }));
    expect(onPress.mock.calls).toEqual([[1], [4]]);
    expect(screen.getByLabelText('Водитель: ищем')).toBeTruthy();
  });

  it('место, о котором сервер не сказал, занять нельзя', async () => {
    const onPress = jest.fn();
    await show(<SeatMap seats={[]} onPress={onPress} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Спереди, занято' }));
    expect(onPress).not.toHaveBeenCalled();
  });

  it('водитель отмечает занятые места и видит имена', async () => {
    const onPress = jest.fn();
    const own: Seat[] = [{ seatNo: 2, status: 'taken', caption: 'Мадина' }];
    await show(<SeatMap seats={own} onPress={onPress} canPress={() => true} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Сзади слева, Мадина' }));
    expect(onPress).toHaveBeenCalledWith(2);
  });

  it('SeatMini считает свободные', async () => {
    await show(<SeatMini seats={seats} />);
    expect(screen.getByLabelText('Свободно мест: 1 из 4')).toBeTruthy();
  });
});

describe('телефон и код', () => {
  it.each([
    ['900000000', '900000000'],
    ['90 000 00 00', '900000000'],
    ['+992 90 000 00 00', '900000000'],
    ['992900000000', '900000000'],
    ['9000000001', '900000000'],
    // номер сам начинается на 992, лишняя цифра не должна съесть его начало
    ['9921234567', '992123456'],
  ])('«%s» это %s', (text, digits) => {
    expect(phoneDigits(text)).toBe(digits);
  });

  it.each([
    ['', ''],
    ['9', '9'],
    ['900', '90 0'],
    ['900000000', '90 000 00 00'],
  ])('маска: «%s» → «%s»', (digits, text) => {
    expect(formatPhone(digits)).toBe(text);
    expect(phoneDigits(text)).toBe(digits);
  });

  it('отдают только цифры', async () => {
    const [onPhone, onCode] = [jest.fn(), jest.fn()];
    await show(
      <>
        <PhoneField value="" onChange={onPhone} />
        <CodeField value="" onChange={onCode} />
      </>,
    );
    await fireEvent.changeText(screen.getByLabelText('Телефон'), '90 12');
    await fireEvent.changeText(screen.getByLabelText('Код из сообщения'), '12-345');
    expect(onPhone).toHaveBeenCalledWith('9012');
    expect(onCode).toHaveBeenCalledWith('1234');
  });
});

describe('Countdown', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-28T05:00:00Z') }));
  afterEach(() => jest.useRealTimers());

  it('считает по часам сервера и сообщает о конце один раз', async () => {
    const onEnd = jest.fn();
    // телефон отстаёт от сервера на минуту
    await show(
      <Countdown until={new Date('2026-12-28T05:03:00Z')} serverOffset={60_000} onEnd={onEnd} />,
    );
    expect(screen.getByText('2:00')).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(15_000));
    expect(screen.getByText('1:45')).toBeTruthy();
    expect(onEnd).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(200_000));
    expect(screen.getByText('0:00')).toBeTruthy();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it.each([
    [165_000, '2:45'],
    [1, '0:01'],
    [-5, '0:00'],
    [3_661_000, '1:01:01'],
  ])('%s мс это %s', (ms, text) => {
    expect(formatLeft(ms)).toBe(text);
  });
});

it('TimeScale: диктор читает промежуток словами', async () => {
  await show(<TimeScale start="04:00" end="20:00" from="08:00" to="10:00" wish="09:00" />);
  expect(screen.getByLabelText('С 08:00 до 10:00, удобнее всего в 09:00')).toBeTruthy();
  for (const label of ['04:00', '08:00', '12:00', '16:00', '20:00'])
    expect(screen.getByText(label)).toBeTruthy();
});

it('галерея переключает язык и тему', async () => {
  await render(<Gallery initialTheme="driver" />);
  await fireEvent.press(screen.getByRole('radio', { name: 'Тоҷикӣ' }));
  expect(screen.getByText('Ба куҷо меравем?')).toBeTruthy();
  await fireEvent.press(screen.getByRole('radio', { name: 'Мусофир' }));
  expect(screen.getByRole('radio', { name: 'Мусофир' })).toBeChecked();
});
