import type { Prisma } from '../../generated/prisma/client.js';

/** MEET-1, MEET-2: место, которое действует сейчас. Новое важнее старого. */
export const currentPlace = (now: Date) =>
  ({
    where: { activeFrom: { lte: now }, OR: [{ activeTo: null }, { activeTo: { gt: now } }] },
    orderBy: { activeFrom: 'desc' },
    take: 1,
  }) satisfies Prisma.City$placesArgs;
