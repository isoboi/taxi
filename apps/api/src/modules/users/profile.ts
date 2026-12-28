import type { Profile } from '@taxi/shared';
import type { User } from '../../generated/prisma/client.js';

/** Только для самого человека: телефон чужим отдаёт отдельная проверка SAFE-3. */
export function toProfile({ id, phone, name, language }: User): Profile {
  // телефон стирается только при удалении аккаунта, а с удалённым войти нельзя
  if (!phone) throw new Error(`У пользователя ${id} нет телефона`);
  return { id, phone, name, language };
}
