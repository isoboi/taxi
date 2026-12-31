import { AppError } from '../../common/app-error.js';
import { lockPhone, lockUser } from '../../common/locks.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Language } from '../../generated/prisma/enums.js';
import type { TripEventInput } from './trips.service.js';

type Tx = Prisma.TransactionClient;

/** Чья заявка и кто поедет. Одинаково для приложения и для звонка диспетчеру. */
export interface Booking {
  /** null: записал сотрудник, аккаунта у человека нет (CANC-15). */
  userId: string | null;
  staffId: string | null;
  name: string;
  phone: string;
  isForOther: boolean;
  language: Language;
  actor: TripEventInput['actor'];
}

interface Rider {
  name: string;
  phone: string;
}

/** Из приложения: себя или другого (SEAT-11). */
export async function bookingOf(tx: Tx, userId: string, rider?: Rider): Promise<Booking> {
  const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
  const phone = rider?.phone ?? user.phone;
  if (!phone) throw new AppError('UNAUTHORIZED');
  return {
    userId,
    staffId: null,
    name: rider?.name ?? user.name,
    phone,
    isForOther: rider !== undefined,
    language: user.language,
    actor: `user:${userId}`,
  };
}

/** По звонку. CALL-1: у телефона есть аккаунт, значит заявка его, и в приложении он её увидит. */
export async function bookingByPhone(
  tx: Tx,
  staffId: string,
  { name, phone }: Rider,
): Promise<Booking> {
  const user = await tx.user.findUnique({ where: { phone } });
  return {
    userId: user?.id ?? null,
    staffId,
    name,
    phone,
    isForOther: false,
    // CALL-4
    language: user?.language ?? 'ru',
    actor: `staff:${staffId}`,
  };
}

export const lockBooker = (tx: Tx, { userId, phone }: Pick<Booking, 'userId' | 'phone'>) =>
  userId ? lockUser(tx, userId) : lockPhone(tx, phone);

export const riderFields = (booking: Booking) => ({
  userId: booking.userId,
  createdByStaffId: booking.staffId,
  riderName: booking.name,
  riderPhone: booking.phone,
  isForOther: booking.isForOther,
});

/** SMS «Вы записаны» нужна тому, кто сам в приложении ничего не нажимал. */
export const needsSms = ({ isForOther, staffId }: Booking) => isForOther || staffId !== null;
