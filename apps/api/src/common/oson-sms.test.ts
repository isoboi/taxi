import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { messages } from '@taxi/i18n';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testEnv } from '../../test/app.js';
import { parseEnv } from './env.js';
import { OsonSms } from './oson-sms.js';
import { OtpSender } from '../modules/auth/otp-sender.js';
import { SmsService } from './sms.service.js';

type Answer = { status: number; body: string } | 'обрыв' | 'молчит';
const ok: Answer = { status: 201, body: '{"status":"ok","txn_id":"t-1","msg_id":"7"}' };
const refuse = (status: number, code: number, msg: string): Answer => ({
  status,
  body: JSON.stringify({ error: { code, msg, timestamp: '2026-12-29 10:00:00' } }),
});

let server: Server;
let url: string;
let answers: Answer[] = [];
let received: { path: string; query: Record<string, string>; token?: string }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '', 'http://stub');
    received.push({
      path: `${request.method} ${pathname}`,
      query: Object.fromEntries(searchParams),
      token: request.headers.authorization,
    });
    const answer = answers.shift() ?? ok;
    if (answer === 'обрыв') request.socket.destroy();
    else if (answer !== 'молчит') response.writeHead(answer.status).end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  answers = [];
  received = [];
});

const send = () =>
  new OsonSms({ url, token: 'test-token', login: 'taxi', sender: 'Taxi' }, 200).send(
    '+992000000001',
    'Код 0042 & всё',
    't-1',
  );

it('отправляет запрос в том виде, какой описан в протоколе', async () => {
  await send();
  expect(received).toEqual([
    {
      path: 'GET /sendsms_v1.php',
      token: 'Bearer test-token',
      query: {
        from: 'Taxi',
        phone_number: '992000000001',
        msg: 'Код 0042 & всё',
        login: 'taxi',
        txn_id: 't-1',
        is_confidential: 'true',
      },
    },
  ]);
});

it.each<Answer>(['обрыв', 'молчит'])('%s: повторяет один раз с тем же txn_id', async (first) => {
  answers = [first, refuse(409, 108, 'Duplicate txn_id. It should be unique.')];
  await send();
  expect(received.map(({ query }) => query.txn_id)).toEqual(['t-1', 't-1']);
});

it('нет связи два раза: ошибка без телефона и кода', async () => {
  answers = ['обрыв', 'обрыв'];
  await expect(send()).rejects.toThrow(/^OsonSMS: нет ответа$/);
  expect(received).toHaveLength(2);
});

it('отказ и непонятный ответ это ошибка, без повтора', async () => {
  answers = [refuse(402, 119, 'Balance overdraft limit has reached.')];
  await expect(send()).rejects.toThrow('119 Balance overdraft');
  answers = [{ status: 502, body: '<html>' }];
  await expect(send()).rejects.toThrow('непонятный ответ 502');
  answers = [{ status: 200, body: '{}' }];
  await expect(send()).rejects.toThrow('непонятный ответ 200');
  expect(received).toHaveLength(3);
});

describe('REG-2: код по SMS', () => {
  it.each(['ru', 'tg'] as const)('%s: на языке человека и в одну часть SMS', async (language) => {
    const env = parseEnv({
      ...testEnv,
      SMS_PROVIDER: 'osonsms',
      SMS_API_URL: url,
      SMS_API_KEY: 'key',
      SMS_LOGIN: 'taxi',
      SMS_SENDER: 'Taxi',
    });
    const sender = new OtpSender(env, new SmsService(env));
    await sender.send({ phone: '+992000000001', channel: 'sms', language }, '0042', 300, 'id-1');
    const { msg = '', txn_id } = received[0]?.query ?? {};
    expect(txn_id).toBe('id-1');
    expect(msg).toBe(
      messages[language].sms.code
        .replace('{app}', messages[language].app.name)
        .replace('{code}', '0042'),
    );
    expect(msg).toContain('0042');
    expect(msg.length).toBeLessThanOrEqual(70);
  });
});
