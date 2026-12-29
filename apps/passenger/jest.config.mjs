import { fileURLToPath } from 'node:url';

export default {
  preset: 'jest-expo/android',
  setupFiles: ['./jest.setup.ts'],
  // pnpm ставит приложению и packages/mobile по своей копии, а подмена хранилища нужна одна на всех
  moduleNameMapper: {
    '^expo-secure-store$': fileURLToPath(import.meta.resolve('expo-secure-store')),
    // событиями с сервера управляет сам тест
    '^socket.io-client$': '<rootDir>/../../packages/mobile/test/socket.ts',
  },
  // pnpm хранит пакеты в .pnpm/<имя>/node_modules, а Babel нужен всем, кто написан для React Native
  transformIgnorePatterns: [
    'node_modules/(?!(\\.pnpm|(jest-)?react-native|@react-native|expo|@expo|@taxi|test-renderer))',
  ],
};
