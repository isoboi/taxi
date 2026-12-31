import type { Prisma } from '../../generated/prisma/client.js';

interface Made {
  createdById: string | null;
}

/** Кто из сотрудников это записал. */
export async function staffNames(tx: Prisma.TransactionClient, rows: Made[]) {
  const ids = [...new Set(rows.flatMap(({ createdById }) => createdById ?? []))];
  const staff = await tx.staff.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  });
  return ({ createdById }: Made) => staff.find(({ id }) => id === createdById) ?? null;
}
