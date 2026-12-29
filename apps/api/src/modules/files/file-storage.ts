import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { ENV, type Env } from '../../common/env.js';

/** Где лежат файлы документов. Отдавать их можно только после проверки прав. */
export abstract class FileStorage {
  abstract save(data: Buffer): Promise<string>;
  abstract read(key: string): Promise<Buffer>;
  /** Не бросает: файл без записи в базе никому не виден, а человеку важен его ответ. */
  abstract remove(key: string): Promise<void>;
}

/** Первый байт файла. Сменится способ шифрования: старые файлы останутся понятны. */
const VERSION = 1;
const IV = 12;
const TAG = 16;
const HEAD = 1 + IV + TAG;
const keyFormat = z.uuid();

/** AES-256-GCM на диске: копия папки без FILES_KEY бесполезна. */
@Injectable()
export class DiskStorage extends FileStorage {
  private readonly logger = new Logger(DiskStorage.name);
  private readonly secret: Buffer;
  private readonly dir: string;

  constructor(@Inject(ENV) env: Env) {
    super();
    this.secret = Buffer.from(env.FILES_KEY, 'base64');
    this.dir = env.FILES_DIR;
  }

  async save(data: Buffer): Promise<string> {
    const key = randomUUID();
    const iv = randomBytes(IV);
    const cipher = createCipheriv('aes-256-gcm', this.secret, iv);
    // имя файла тоже подписано: подменить один документ другим на диске нельзя
    cipher.setAAD(Buffer.from(key));
    const body = Buffer.concat([cipher.update(data), cipher.final()]);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(
      this.path(key),
      Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]),
      { flag: 'wx', mode: 0o600 },
    );
    return key;
  }

  async read(key: string): Promise<Buffer> {
    // в данных для разработки файлов нет
    if (!keyFormat.safeParse(key).success) throw new AppError('NOT_FOUND');
    const file = await readFile(this.path(key)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      this.logger.error(`Нет файла ${key}, а в базе он есть`);
      throw new AppError('NOT_FOUND');
    });
    if (file[0] !== VERSION || file.length < HEAD) throw new Error(`Файл ${key} повреждён`);
    const decipher = createDecipheriv('aes-256-gcm', this.secret, file.subarray(1, 1 + IV));
    decipher.setAAD(Buffer.from(key));
    decipher.setAuthTag(file.subarray(1 + IV, HEAD));
    return Buffer.concat([decipher.update(file.subarray(HEAD)), decipher.final()]);
  }

  async remove(key: string): Promise<void> {
    if (!keyFormat.safeParse(key).success) return;
    await rm(this.path(key), { force: true }).catch((error: unknown) =>
      this.logger.error(`Файл ${key} не удалён: ${String(error)}`),
    );
  }

  private path(key: string): string {
    return join(this.dir, key);
  }
}
