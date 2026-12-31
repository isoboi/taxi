import type { Logger } from '@nestjs/common';
import { redact } from '@taxi/shared';
import { reportError } from './error-reports.js';

/** По очереди. Одна сломанная запись не должна остановить остальные: worker придёт к ней снова. */
export async function eachSafely<Item extends { id: string }>(
  logger: Logger,
  items: Item[],
  job: (item: Item) => Promise<unknown>,
): Promise<void> {
  for (const item of items)
    try {
      await job(item);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      logger.error(redact(`${item.id}: ${text}`));
      reportError(error, { item: item.id });
    }
}
