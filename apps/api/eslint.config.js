import config from '@taxi/config/eslint';

const message = 'Время только через Clock: иначе его не проверить тестом';

export default [
  ...config,
  {
    // страница для близких: работает в браузере
    files: ['assets/**/*.js'],
    languageOptions: {
      globals: Object.fromEntries(
        [
          ...['document', 'location', 'matchMedia', 'fetch', 'URL', 'DOMParser'],
          ...['setInterval', 'clearInterval'],
        ].map((name) => [name, 'readonly']),
      ),
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['**/*.test.ts', 'src/common/clock.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message,
        },
      ],
    },
  },
];
