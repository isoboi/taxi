import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomInt,
} from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../../common/env.js';

const IV = 12;
const TAG = 16;
// без похожих 0 и o, 1 и l: пароль диктуют по телефону
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';

/** Секреты сотрудников. Сменили STAFF_JWT_SECRET: код из приложения подключают заново. */
@Injectable()
export class StaffSecrets {
  private readonly key: Buffer;

  constructor(@Inject(ENV) env: Env) {
    this.key = Buffer.from(hkdfSync('sha256', env.STAFF_JWT_SECRET, '', 'staff-totp', 32));
  }

  newToken(): string {
    return randomBytes(32).toString('base64url');
  }

  /** Токен случайный и длинный, обычного хеша достаточно. */
  hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  newPassword(): string {
    return Array.from({ length: 14 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  }

  newTotp(): Buffer {
    return randomBytes(20);
  }

  /** Копия базы без ключа сервера не даёт второго фактора. */
  encrypt(secret: Buffer, staffId: string): string {
    const iv = randomBytes(IV);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    // чужой секрет, переписанный в другую строку базы, не откроется
    cipher.setAAD(Buffer.from(staffId));
    const body = Buffer.concat([cipher.update(secret), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  decrypt(stored: string, staffId: string): Buffer {
    const data = Buffer.from(stored, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, IV));
    decipher.setAAD(Buffer.from(staffId));
    decipher.setAuthTag(data.subarray(IV, IV + TAG));
    return Buffer.concat([decipher.update(data.subarray(IV + TAG)), decipher.final()]);
  }
}
