// размеры экрана и защищённую память даёт телефон, в тестах их нет
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('expo-secure-store', () => {
  const items = new Map<string, string>();
  return {
    getItemAsync: jest.fn(async (key: string) => items.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => void items.set(key, value)),
    deleteItemAsync: jest.fn(async (key: string) => void items.delete(key)),
  };
});
// календарь рисует сам телефон
jest.mock('@react-native-community/datetimepicker', () => ({
  __esModule: true,
  default: () => null,
  DateTimePickerAndroid: { open: jest.fn() },
}));
// камера, галерея и файлы есть только в телефоне. Тест решает, что они ответят
jest.mock('expo-camera', () => ({
  CameraView: 'CameraView',
  Camera: { requestCameraPermissionsAsync: jest.fn() },
}));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: { manipulate: jest.fn() },
}));
jest.mock('expo-file-system', () => {
  const deleted: string[] = [];
  return {
    deleted,
    Paths: { cache: 'cache' },
    File: function File(uri: string) {
      return new Blob([uri]);
    },
    Directory: function Directory(_: string, name: string) {
      return { exists: true, delete: () => deleted.push(name) };
    },
  };
});
