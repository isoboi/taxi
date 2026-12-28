import { expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.js';

it('пароль проходит проверку, чужой нет, одинаковые пароли дают разный хеш', async () => {
  const hash = await hashPassword('верный пароль');
  expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  expect(await verifyPassword('верный пароль', hash)).toBe(true);
  expect(await verifyPassword('другой', hash)).toBe(false);
  expect(await verifyPassword('верный пароль', 'мусор')).toBe(false);
  expect(await hashPassword('верный пароль')).not.toBe(hash);
});
