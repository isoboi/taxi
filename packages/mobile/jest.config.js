export default {
  preset: 'jest-expo/android',
  setupFiles: ['./jest.setup.ts'],
  // pnpm хранит пакеты в .pnpm/<имя>/node_modules, а Babel нужен всем, кто написан для React Native
  transformIgnorePatterns: [
    'node_modules/(?!(\\.pnpm|(jest-)?react-native|@react-native|expo|@expo|@taxi|test-renderer))',
  ],
};
