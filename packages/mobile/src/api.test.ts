import { profileSchema } from '@taxi/shared';
import { Api } from './api';

const user = {
  id: '5f0c2f0a-6a53-4a53-9d5c-0d6f3f1f2b11',
  phone: '+992900000001',
  name: 'Мадина',
  language: 'ru' as const,
};

it('три запроса сразу продлевают вход один раз: повтор токена закрыл бы все входы', async () => {
  let renewals = 0;
  globalThis.fetch = jest.fn(async (url: string, init: { headers: Record<string, string> }) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const answer = (ok: boolean, body: object) => ({ ok, text: async () => JSON.stringify(body) });
    if (url.endsWith('/auth/refresh')) {
      renewals += 1;
      return answer(true, { access: 'new', refresh: 'r2' });
    }
    return init.headers.Authorization === 'Bearer new'
      ? answer(true, user)
      : answer(false, { code: 'UNAUTHORIZED', message: '' });
  }) as unknown as typeof fetch;

  const api = new Api({ url: 'http://api', app: 'driver', version: '1.0.0' });
  await api.signIn({ access: 'old', refresh: 'r1', user, isNew: false });
  const me = () => api.call(profileSchema, 'GET', '/me');
  expect(await Promise.all([me(), me(), me()])).toEqual([user, user, user]);
  expect(renewals).toBe(1);
});
