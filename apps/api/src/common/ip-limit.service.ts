import { isIPv6 } from 'node:net';
import { Injectable } from '@nestjs/common';
import { AppError } from './app-error.js';
import { RedisService } from './redis.service.js';

@Injectable()
export class IpLimitService {
  constructor(private readonly redis: RedisService) {}

  /** Не больше limit действий с одного адреса за окно. Окно начинается с первого действия. */
  async hit(action: string, ip: string, limit: number, windowSec: number): Promise<void> {
    const key = `limit:${action}:${network(ip)}`;
    const count = await this.redis.client.incr(key);
    if (count === 1) await this.redis.client.expire(key, windowSec);
    if (count <= limit) return;
    const left = await this.redis.client.ttl(key);
    // срока нет, если сервер упал между incr и expire: ставим его сейчас, иначе запрет вечный
    if (left < 0) await this.redis.client.expire(key, windowSec);
    throw new AppError('RATE_LIMITED', { retryAfterSec: left < 0 ? windowSec : left });
  }
}

/** Одному человеку выдают целую сеть IPv6 /64, поэтому считаем её за один адрес. */
export function network(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return mapped;
  if (!isIPv6(ip)) return ip;
  const [head = '', tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array.from({ length: zeros }, () => '0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
