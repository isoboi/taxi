import { ApiFailure } from './api-failure';
import { reportError, startErrorReports } from './error-reports';

it('ошибка уходит без данных людей, отказ сервера не уходит', async () => {
  const sent: string[] = [];
  const answer = (_url: unknown, init?: RequestInit) => {
    const { body } = init ?? {};
    sent.push(typeof body === 'string' ? body : new TextDecoder().decode(body as Uint8Array));
    return Promise.resolve(new Response('{}'));
  };
  vi.stubGlobal('fetch', answer);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  history.replaceState(null, '', '/drivers/42?search=992900001234');
  try {
    reportError(new Error('Sentry не подключён'));
    startErrorReports('https://key@sentry.example/1');
    reportError(new ApiFailure('FORBIDDEN'));
    reportError(new Error('обёртка', { cause: new ApiFailure('NO_CONNECTION') }));
    reportError(new TypeError('сломалось на +992900001234'));

    await vi.waitFor(() => expect(sent).toHaveLength(1), 5000);
    expect(sent[0]).toContain('сломалось на ***34');
    expect(sent[0]).toContain('"page":"drivers"');
    expect(sent[0]).not.toContain('992900001234');
    expect(sent[0]).not.toContain('search=');
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    history.replaceState(null, '', '/');
  }
});
