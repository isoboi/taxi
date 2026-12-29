import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { TokensService } from '../src/modules/auth/tokens.service.js';
import type { startApp } from './app.js';

type Server = Awaited<ReturnType<typeof startApp>>;

export interface Person {
  id: string;
  name: string;
  phone: string;
  access: string;
}

/** Люди с настоящим входом. next() каждый раз даёт нового: лимиты прошлых тестов не мешают. */
export async function createPeople(server: Server, prisma: PrismaClient, count: number) {
  const signIn = async (id: string, name: string, phone: string): Promise<Person> => {
    const expiresAt = new Date('2031-01-01');
    const session = await prisma.session.create({
      data: { userId: id, app: 'passenger', refreshHash: randomUUID(), expiresAt },
    });
    const claims = { userId: id, sessionId: session.id };
    return {
      id,
      name,
      phone,
      access: await server.app.get(TokensService).signAccess(claims, 60 * 24 * 30),
    };
  };
  const users = Array.from({ length: count }, (_, i) => ({
    id: randomUUID(),
    name: `Человек${i}`,
    phone: `+99200${String(5000 + i).padStart(7, '0')}`,
  }));
  await prisma.user.createMany({ data: users });
  const crowd = await Promise.all(users.map(({ id, name, phone }) => signIn(id, name, phone)));
  let used = 0;
  const next = (): Person => {
    const one = crowd[used++];
    if (!one) throw new Error('люди кончились');
    return one;
  };
  return { next, signIn };
}

export async function call(
  server: Server,
  who: Person,
  method: string,
  path: string,
  body?: object,
  key?: string,
) {
  const response = await server.fetch(`/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${who.access}`,
      'Content-Type': 'application/json',
      ...(key && { 'Idempotency-Key': key }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, text, json: text ? (JSON.parse(text) as unknown) : null };
}
export type Reply = Awaited<ReturnType<typeof call>>;
