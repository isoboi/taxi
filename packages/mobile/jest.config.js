export default {
  preset: 'jest-expo/android',
  setupFiles: ['./jest.setup.ts'],
  // событиями с сервера управляет сам тест
  moduleNameMapper: { '^socket.io-client$': '<rootDir>/test/socket.ts' },
  // pnpm хранит пакеты в .pnpm/<имя>/node_modules, а Babel нужен всем, кто написан для React Native
  transformIgnorePatterns: [
    'node_modules/(?!(\\.pnpm|(jest-)?react-native|@react-native|expo|@expo|@taxi|test-renderer))',
  ],
};
