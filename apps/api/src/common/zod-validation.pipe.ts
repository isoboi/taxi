import type { PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';
import { AppError } from './app-error.js';

/** @Body(new ZodValidationPipe(schema)). nestjs-zod не поддерживает NestJS 12. */
export class ZodValidationPipe<Output> implements PipeTransform<unknown, Output> {
  constructor(private readonly schema: ZodType<Output>) {}

  transform(value: unknown): Output {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    // присланное значение не возвращаем: там может быть телефон или код
    const fields = result.error.issues.map(({ path, code }) => ({ path: path.join('.'), code }));
    throw new AppError('VALIDATION', { fields });
  }
}
