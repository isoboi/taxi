import { randomUUID } from 'node:crypto';
import type { StaffRole } from '@taxi/shared';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { StaffSecrets } from '../src/modules/auth/staff-secrets.js';
import { type startApp, testEnv } from './app.js';

type Server = Awaited<ReturnType<typeof startApp>>;

export interface Worker {
  id: string;
  cookie: string;
}

/** Сотрудник, который уже вошёл до конца. */
export async function signInStaff(
  server: Server,
  prisma: PrismaClient,
  role: StaffRole,
): Promise<Worker> {
  const id = randomUUID();
  const secrets = server.app.get(StaffSecrets);
  const token = secrets.newToken();
  const now = server.clock.now();
  await prisma.staff.create({
    data: {
      id,
      login: id.slice(0, 13),
      name: `Сотрудник ${role}`,
      passwordHash: 'нет',
      role,
      mustChangePassword: false,
      totpConfirmedAt: now,
      sessions: {
        create: {
          tokenHash: secrets.hashToken(token),
          verifiedAt: now,
          expiresAt: new Date('2031-01-01'),
        },
      },
    },
  });
  return { id, cookie: `taxi_staff=${token}` };
}

export async function askAdmin(
  server: Server,
  cookie: string | null,
  method: string,
  path: string,
  body?: object,
  headers: Record<string, string> = { Origin: testEnv.ADMIN_URL },
) {
  const response = await server.fetch(`/v1/admin${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie && { Cookie: cookie }),
      ...headers,
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  const data = Buffer.from(await response.arrayBuffer());
  const isJson = response.headers.get('content-type')?.includes('json') ?? false;
  return {
    status: response.status,
    headers: response.headers,
    data,
    json: isJson ? (JSON.parse(data.toString()) as unknown) : null,
  };
}
export type AdminReply = Awaited<ReturnType<typeof askAdmin>>;
