import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { TelegramGateway } from './telegram-gateway.js';

let server: Server;
let gateway: TelegramGateway;
let answer = { status: 200, body: '{"ok":true,"result":{}}' };
let received: { url?: string; headers: IncomingHttpHeaders; body: string } | undefined;

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      received = { url: request.url, headers: request.headers, body };
      response.writeHead(answer.status).end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  gateway = new TelegramGateway('test-token', `http://127.0.0.1:${port}`);
});
afterAll(() => void server.close());

const send = () => gateway.sendCode('+992000000001', '0042', 300);

it('отправляет наш код в том виде, какой описан в документации', async () => {
  await send();
  expect(received?.url).toBe('/sendVerificationMessage');
  expect(received?.headers.authorization).toBe('Bearer test-token');
  expect(JSON.parse(received?.body ?? '')).toEqual({
    phone_number: '+992000000001',
    code: '0042',
    ttl: 300,
  });
});

it('отказ и непонятный ответ это ошибка', async () => {
  answer = { status: 200, body: '{"ok":false,"error":"ACCESS_TOKEN_INVALID"}' };
  await expect(send()).rejects.toThrow('ACCESS_TOKEN_INVALID');
  answer = { status: 502, body: '<html>' };
  await expect(send()).rejects.toThrow('непонятный ответ 502');
});
