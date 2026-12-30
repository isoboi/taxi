import { fileURLToPath } from 'node:url';

export default {
  preset: 'jest-expo/android',
  setupFiles: ['./jest.setup.ts'],
  // pnpm ставит приложению и packages/mobile по своей копии, а подмены нужны одни на всех
  moduleNameMapper: {
    '^expo-secure-store$': fileURLToPath(import.meta.resolve('expo-secure-store')),
    '^@react-native-community/datetimepicker$': fileURLToPath(
      import.meta.resolve('@react-native-community/datetimepicker'),
    ),
    '^expo-notifications$': fileURLToPath(import.meta.resolve('expo-notifications')),
    '^expo-task-manager$': fileURLToPath(import.meta.resolve('expo-task-manager')),
    // событиями с сервера управляет сам тест
    '^socket.io-client$': '<rootDir>/../../packages/mobile/test/socket.ts',
  },
  // pnpm хранит пакеты в .pnpm/<имя>/node_modules, а Babel нужен всем, кто написан для React Native
  transformIgnorePatterns: [
    'node_modules/(?!(\\.pnpm|(jest-)?react-native|@react-native|expo|@expo|@taxi|test-renderer))',
  ],
};
