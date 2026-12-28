import { expect, it } from 'vitest';
import { startApp } from '../test/app.js';

it('без DATABASE_URL сервер не запускается', async () => {
  await expect(startApp({ DATABASE_URL: '' })).rejects.toThrow('DATABASE_URL: не задана');
});
