import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import {
  DOCUMENT_TYPES,
  type DocumentType,
  type DriverDocumentView,
  type DriverView,
} from '@taxi/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Camera } from 'expo-camera';
import * as FileSystem from 'expo-file-system';
import * as Notifications from 'expo-notifications';
import { ImageManipulator } from 'expo-image-manipulator';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { Linking } from 'react-native';
import { config, id, isDisabled, press, Refusal, server, show, startServer } from '../../test/app';
import { DocumentScreen } from './document-screen';
import { DocumentsScreen } from './documents-screen';
import { VehicleScreen } from './vehicle-screen';

const mockRouter = { push: jest.fn(), back: jest.fn() };
let mockParams: Record<string, string> = {};
const mockRedirect = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  Redirect: ({ href }: { href: string }) => {
    mockRedirect(href);
    return null;
  },
}));

const CAR = { plate: '7777AB01', model: 'Toyota Camry', color: 'белый' };
type Parts = Partial<Record<DocumentType, Partial<DriverDocumentView>>>;
const papers = (status: DriverDocumentView['status'], parts: Parts = {}) =>
  DOCUMENT_TYPES.map((type, index) => ({
    type,
    id: status === 'missing' ? null : id(index + 1),
    status,
    number: null,
    expiresAt: null,
    reason: null,
    hasValid: status === 'approved',
    ...parts[type],
  }));
const driver = (part: Partial<DriverView> = {}): DriverView => ({
  status: 'draft',
  reason: null,
  documents: papers('missing'),
  vehicle: null,
  hasQr: false,
  blockedUntil: null,
  closedBy: 'DRIVER_NOT_APPROVED',
  ...part,
});
const approved = (part: Partial<DriverView> = {}) =>
  driver({
    status: 'approved',
    documents: papers('approved', { passport: { expiresAt: '2090-06-01' } }),
    vehicle: CAR,
    closedBy: null,
    ...part,
  });

const UPLOAD = 'POST /driver/documents';

beforeEach(async () => {
  jest.clearAllMocks();
  mockParams = { type: 'passport' };
  await startServer({ 'GET /driver/me': driver(), 'GET /config': new Refusal('INTERNAL') });
  jest.mocked(Camera.requestCameraPermissionsAsync).mockResolvedValue({ granted: true } as never);
  let shots = 0;
  jest.mocked(ImageManipulator.manipulate).mockImplementation(
    () =>
      ({
        renderAsync: async () => ({ saveAsync: async () => ({ uri: `small-${++shots}.jpg` }) }),
      }) as never,
  );
});

describe('1. Документы', () => {
  it('DRV-1: новый водитель видит, чего не хватает, отправить нельзя', async () => {
    server.answers['GET /driver/me'] = driver({
      documents: papers('draft', { selfie: { status: 'missing', id: null } }),
    });
    await show(<DocumentsScreen />);
    expect(await screen.findByText('Осталось: селфи, данные машины')).toBeTruthy();
    expect(isDisabled('Отправить на проверку')).toBe(true);
    await press('Селфи: Снять');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/documents/[type]',
      params: { type: 'selfie' },
    });
  });

  it('всё есть: отправил, дальше менять нельзя', async () => {
    server.answers['GET /driver/me'] = driver({ documents: papers('draft'), vehicle: CAR });
    server.answers['POST /driver/submit'] = driver({
      status: 'pending',
      documents: papers('pending'),
      vehicle: CAR,
    });
    await show(<DocumentsScreen />);
    await press('Отправить на проверку');
    expect(await screen.findByText(/Документы на проверке/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Паспорт|Изменить|Отправить/ })).toBeNull();
  });

  it('REG-6: про уведомления спрашиваем после отправки, а не раньше', async () => {
    jest
      .mocked(Notifications.getPermissionsAsync)
      .mockResolvedValue({ granted: false, canAskAgain: true } as never);
    server.answers['GET /driver/me'] = driver({ documents: papers('draft'), vehicle: CAR });
    server.answers['POST /driver/submit'] = driver({
      status: 'pending',
      documents: papers('pending'),
      vehicle: CAR,
    });
    await show(<DocumentsScreen />);
    await screen.findByRole('button', { name: 'Отправить на проверку' });
    expect(screen.queryByText('Сообщим о документах и поездках')).toBeNull();
    await press('Отправить на проверку');
    expect(await screen.findByText('Сообщим о документах и поездках')).toBeTruthy();
  });

  it('отправил второй раз после просьбы переснять: это новый запрос, а не повтор', async () => {
    const ready = driver({ documents: papers('draft'), vehicle: CAR });
    server.answers['GET /driver/me'] = ready;
    // модератор ответил, водитель переснял: анкета снова готова
    server.answers['POST /driver/submit'] = ['OFFLINE', ready, ready];
    await show(<DocumentsScreen />);
    for (let i = 0; i < 3; i++) await press('Отправить на проверку');
    const keys = server
      .sent('POST /driver/submit')
      .map(({ headers }) => headers['Idempotency-Key']);
    // после обрыва ключ тот же, после ответа другой
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('срок вышел, пока снимок ждал отправки: его нужно переснять', async () => {
    server.answers['GET /driver/me'] = driver({
      documents: papers('draft', { passport: { expiresAt: '2020-01-01' } }),
      vehicle: CAR,
    });
    await show(<DocumentsScreen />);
    expect(await screen.findByText('Осталось: паспорт')).toBeTruthy();
  });

  it('нужен новый снимок: видна причина', async () => {
    server.answers['GET /driver/me'] = driver({
      status: 'needs_photo',
      documents: papers('approved', {
        selfie: { status: 'needs_photo', reason: 'Лицо не видно', hasValid: false },
      }),
      vehicle: CAR,
    });
    await show(<DocumentsScreen />);
    expect(await screen.findByText('Лицо не видно')).toBeTruthy();
    expect(screen.getByText('Осталось: селфи')).toBeTruthy();
  });

  it('DOC-5: отказ, причина и звонок диспетчеру, менять нельзя', async () => {
    const call = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    server.answers['GET /driver/me'] = driver({
      status: 'rejected',
      reason: 'Чужие права.',
      documents: papers('rejected'),
      vehicle: CAR,
    });
    server.answers['GET /config'] = { ...config, dispatcherPhone: '+992000000000' };
    await show(<DocumentsScreen />);
    expect(
      await screen.findByText(
        'Документы не приняты. Чужие права. Чтобы подать документы снова, позвоните диспетчеру',
      ),
    ).toBeTruthy();
    await press('Позвонить диспетчеру');
    expect(call).toHaveBeenCalledWith('tel:+992000000000');
    expect(screen.queryByRole('button', { name: /Паспорт|Отправить/ })).toBeNull();
  });

  it('DOC-1, DOC-2, CANC-8: проверен, срок вышел, новый на проверке, заблокирован', async () => {
    server.answers['GET /driver/me'] = approved();
    const first = await show(<DocumentsScreen />);
    expect(await screen.findByText('Вы проверены')).toBeTruthy();
    expect(screen.getByText('Действует до 1 июня 2090')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Отправить на проверку' })).toBeNull();
    await first.unmount();

    server.answers['GET /driver/me'] = approved({
      closedBy: 'DOCUMENT_EXPIRED',
      documents: papers('approved', { passport: { status: 'expired', expiresAt: '2020-01-01' } }),
    });
    const second = await show(<DocumentsScreen />);
    expect(await screen.findByText('Срок документа вышел, загрузите новый')).toBeTruthy();
    await second.unmount();

    server.answers['GET /driver/me'] = approved({
      documents: papers('approved', { passport: { status: 'pending' } }),
    });
    const third = await show(<DocumentsScreen />);
    expect(await screen.findByText('Прежний документ пока действует.')).toBeTruthy();
    await third.unmount();

    server.answers['GET /driver/me'] = approved({
      closedBy: 'DRIVER_BLOCKED',
      blockedUntil: '2030-01-19T19:00:00Z',
    });
    await show(<DocumentsScreen />);
    expect(await screen.findByText('Новые поездки закрыты до 20 января 2030')).toBeTruthy();
  });

  it('нет связи: причина и «Повторить», выйти можно', async () => {
    server.answers['GET /driver/me'] = 'OFFLINE';
    await show(<DocumentsScreen />);
    expect(await screen.findByText(/Нет связи/, {}, { timeout: 4000 })).toBeTruthy();
    server.answers['GET /driver/me'] = driver();
    await press('Повторить');
    expect(await screen.findByText('Паспорт')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Выйти' })).toBeTruthy();
  });
});

describe('съёмка', () => {
  const shoot = async () => {
    await press('Снять');
    // до готовности камеры кнопка не нажимается
    expect(isDisabled('Сделать снимок')).toBe(true);
    await act(async () => findCamera().props.onCameraReady());
    await press('Сделать снимок');
  };
  const findCamera = () => {
    const [camera] = screen.root!.queryAll((node) => node.type === 'CameraView');
    return camera!;
  };
  /** Срок выбирают в календаре телефона. */
  const pickDate = async () => {
    await press('Выбрать дату');
    const options = jest.mocked(DateTimePickerAndroid.open).mock.calls.at(-1)?.[0];
    await act(async () => options?.onValueChange?.({} as never, new Date(2090, 5, 1, 12)));
  };
  const gallery = () =>
    jest.mocked(launchImageLibraryAsync).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'IMG_Худжанд.heic', width: 1, height: 1 }],
    });

  it('DOC-3: из галереи, без срока не отправить, со сроком уходит и файлы стираются', async () => {
    gallery();
    server.answers[UPLOAD] = driver({ documents: papers('draft') });
    const { unmount } = await show(<DocumentScreen />);
    await press('Выбрать из галереи');
    expect(await screen.findByLabelText('Ваш снимок')).toBeTruthy();
    expect(isDisabled('Отправить')).toBe(true);
    await pickDate();
    await fireEvent.changeText(screen.getByLabelText('Номер документа'), ' A123 ');
    await press('Отправить');
    const [call] = server.sent(UPLOAD);
    const form = call?.body as FormData;
    expect([form.get('type'), form.get('expiresAt'), form.get('number')]).toEqual([
      'passport',
      '2090-06-01',
      'A123',
    ]);
    expect(call?.headers['Content-Type']).toBeUndefined();
    expect(ImageManipulator.manipulate).toHaveBeenCalledWith('IMG_Худжанд.heic', {
      maxWidth: 2000,
      maxHeight: 2000,
    });
    expect(mockRouter.back).toHaveBeenCalled();
    const { deleted } = FileSystem as unknown as { deleted: string[] };
    deleted.length = 0;
    await unmount();
    expect(deleted).toEqual(['Camera', 'ImagePicker', 'ImageManipulator']);
  });

  it('обрыв связи: снимок на месте, повтор с тем же ключом', async () => {
    gallery();
    mockParams = { type: 'vehicle_photo' };
    server.answers[UPLOAD] = ['OFFLINE', driver()];
    await show(<DocumentScreen />);
    await press('Выбрать из галереи');
    await press('Отправить');
    expect(await screen.findByText(/Нет связи/)).toBeTruthy();
    expect(screen.getByLabelText('Ваш снимок')).toBeTruthy();
    await press('Отправить');
    const keys = server.sent(UPLOAD).map(({ headers }) => headers['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  it('другой снимок того же документа: это уже новый запрос', async () => {
    gallery();
    mockParams = { type: 'vehicle_photo' };
    server.answers[UPLOAD] = ['OFFLINE', driver()];
    await show(<DocumentScreen />);
    await press('Выбрать из галереи');
    await press('Отправить');
    await press('Выбрать из галереи');
    await press('Отправить');
    const keys = server.sent(UPLOAD).map(({ headers }) => headers['Idempotency-Key']);
    expect(new Set(keys).size).toBe(2);
  });

  it('камера запрещена: дорога в настройки', async () => {
    const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    jest
      .mocked(Camera.requestCameraPermissionsAsync)
      .mockResolvedValue({ granted: false } as never);
    await show(<DocumentScreen />);
    await press('Снять');
    await press('Открыть настройки');
    expect(settings).toHaveBeenCalled();
  });

  it('селфи: только передняя камера, галереи нет', async () => {
    mockParams = { type: 'selfie' };
    await show(<DocumentScreen />);
    await screen.findByRole('button', { name: 'Снять' });
    expect(screen.queryByRole('button', { name: 'Выбрать из галереи' })).toBeNull();
    await press('Снять');
    expect(findCamera().props.facing).toBe('front');
    await press('Закрыть');
    expect(screen.getByRole('button', { name: 'Снять' })).toBeTruthy();
  });

  it('камера не сняла: говорим и даём попробовать ещё', async () => {
    await show(<DocumentScreen />);
    await press('Снять');
    await act(async () => findCamera().props.onMountError());
    expect(await screen.findByText(/Камера не открылась/)).toBeTruthy();
    await shoot();
    expect(await screen.findByText(/Камера не открылась/)).toBeTruthy();
  });

  it('сервер не открыл снимок: просим новый', async () => {
    gallery();
    mockParams = { type: 'vehicle_photo' };
    server.answers[UPLOAD] = new Refusal('VALIDATION', {
      fields: [{ path: 'file', code: 'not_an_image' }],
    });
    await show(<DocumentScreen />);
    await press('Выбрать из галереи');
    await press('Отправить');
    expect(await screen.findByText(/сделайте новый/)).toBeTruthy();
    expect(screen.queryByLabelText('Ваш снимок')).toBeNull();
  });

  it('DOC-5: анкету уже смотрят, экран съёмки закрыт', async () => {
    server.answers['GET /driver/me'] = driver({ status: 'pending', documents: papers('pending') });
    await show(<DocumentScreen />);
    await waitFor(() => expect(mockRedirect).toHaveBeenCalledWith('/'));
  });
});

describe('машина', () => {
  const SAVE = 'PUT /driver/vehicle';
  const fill = async (plate: string) => {
    await fireEvent.changeText(await screen.findByLabelText('Номер машины'), plate);
    await fireEvent.changeText(screen.getByLabelText('Марка и модель'), 'Opel Astra');
    await fireEvent.changeText(screen.getByLabelText('Цвет'), 'синий');
  };

  it('пустое не уходит, номер приводим к одному виду', async () => {
    server.answers[SAVE] = driver({ vehicle: CAR });
    await show(<VehicleScreen />);
    await press('Сохранить');
    expect(screen.getByText('Напишите марку и модель')).toBeTruthy();
    expect(server.sent(SAVE)).toHaveLength(0);
    await fill('12 34 ав 01');
    await press('Сохранить');
    expect(server.sent(SAVE)[0]?.body).toEqual({
      plate: '1234AB01',
      model: 'Opel Astra',
      color: 'синий',
    });
    expect(mockRouter.back).toHaveBeenCalled();
  });

  it('чужой номер: говорим у поля', async () => {
    server.answers[SAVE] = new Refusal('VALIDATION', {
      fields: [{ path: 'plate', code: 'taken' }],
    });
    await show(<VehicleScreen />);
    await fill('1234AB01');
    await press('Сохранить');
    expect(await screen.findByText(/уже записана на другого водителя/)).toBeTruthy();
  });

  it('DOC-4: проверенный водитель сначала видит, чем это грозит', async () => {
    server.answers['GET /driver/me'] = approved();
    server.answers[SAVE] = driver({ vehicle: CAR });
    await show(<VehicleScreen />);
    // ничего не поменял: спрашивать не о чем
    await press('Сохранить');
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    await fill('1234AB01');
    await press('Сохранить');
    expect(screen.getByText(/Новые поездки закроются/)).toBeTruthy();
    expect(server.sent(SAVE)).toHaveLength(0);
    await press('Изменить и пройти проверку');
    expect(server.sent(SAVE)).toHaveLength(1);
  });
});
