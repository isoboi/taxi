import { createHmac, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from './env.js';

/**
 * Ключ в уведомлении с вопросом: им отвечают, даже если вход на телефоне устарел.
 * Подходит только к своему вопросу. Срок не нужен: он есть у самого вопроса, а повторный
 * ответ ничего не меняет.
 */
@Injectable()
export class AnswerKeyService {
  private readonly secret: string;

  constructor(@Inject(ENV) env: Env) {
    this.secret = env.JWT_SECRET;
  }

  of(questionId: string): string {
    // «answer:» отделяет эту подпись от кодов входа и токенов, где тот же секрет
    return createHmac('sha256', this.secret).update(`answer:${questionId}`).digest('base64url');
  }

  isValid(questionId: string, key: string): boolean {
    const [real, given] = [Buffer.from(this.of(questionId)), Buffer.from(key)];
    return real.length === given.length && timingSafeEqual(real, given);
  }
}
