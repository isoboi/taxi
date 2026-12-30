import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ExpoPush, type PushMessage } from './expo-push.js';

let server: Server;
let push: ExpoPush;
let answer = { status: 200, body: '' };
let received: { path?: string; body: unknown }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => (body += part));
    request.on('end', () => {
      received.push({ path: request.url, body: JSON.parse(body) as unknown });
      response.writeHead(answer.status).end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  push = new ExpoPush(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});
afterAll(() => server.close());

const message: PushMessage = {
  to: 'ExponentPushToken[secret]',
  title: 'Заголовок',
  body: 'Текст',
  data: { type: 'trip_full' },
  channelId: 'trip',
  priority: 'normal',
  sound: 'default',
  ttl: 60,
};
const reply = (status: number, body: unknown) =>
  (answer = { status, body: typeof body === 'string' ? body : JSON.stringify(body) });

it('Expo: по ответу на каждый телефон, адреса в ошибках нет', async () => {
  received = [];
  reply(200, {
    data: [
      { status: 'ok', id: 't-1' },
      {
        status: 'error',
        message: '"ExponentPushToken[secret]" is not registered',
        details: { error: 'DeviceNotRegistered' },
      },
    ],
  });
  expect(await push.send([message, message])).toEqual([
    { ok: true, id: 't-1' },
    { ok: false, isGone: true, error: 'Expo: DeviceNotRegistered' },
  ]);
  expect(received).toEqual([{ path: '/send', body: [message, message] }]);
});

it('Expo: квитанции, неготовой в ответе нет', async () => {
  received = [];
  reply(200, {
    data: { a: { status: 'ok' }, b: { status: 'error', details: { error: 'MessageTooBig' } } },
  });
  expect([...(await push.receipts(['a', 'b', 'c']))]).toEqual([
    ['a', { ok: true, id: 'a' }],
    ['b', { ok: false, isGone: false, error: 'Expo: MessageTooBig' }],
  ]);
  expect(received).toEqual([{ path: '/getReceipts', body: { ids: ['a', 'b', 'c'] } }]);
});

it('Expo: сбой и непонятный ответ это ошибка, отправку повторят', async () => {
  reply(503, 'занято');
  await expect(push.send([message])).rejects.toThrow('ответ 503');
  reply(200, '<html>');
  await expect(push.send([message])).rejects.toThrow();
  reply(200, { data: [] });
  await expect(push.send([message])).rejects.toThrow('ответов меньше');
});
