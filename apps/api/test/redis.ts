import { inject } from 'vitest';

/**
 * Redis один на все файлы, а идут они одновременно. Файл, который очищает его перед тестом,
 * берёт свой номер базы и чистит через flushdb: иначе сбросил бы счётчики соседям.
 */
export const redisUrl = (database = 0) => `${inject('redisUrl')}/${database}`;
