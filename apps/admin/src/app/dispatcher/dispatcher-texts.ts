import { format } from '@taxi/i18n';
import { adminTexts } from '@taxi/i18n/admin';
import { priceRange, serviceMinutes, somoni, toTime } from '@taxi/shared';
import { durationText } from '../catalog/catalog-texts';

const t = adminTexts.dispatcher;

interface Times {
  start: string;
  end: string;
}

const timeText = (at: string): string => toTime(serviceMinutes(new Date(at)));

/** «10:00» или «с 09:00 до 11:00». */
export const leaveText = ({ start, end }: Times): string =>
  start === end ? timeText(start) : format(t.between, { from: timeText(start), to: timeText(end) });

/** Насколько машина подходит к времени, которое назвал человек. */
export function fitText({ start, end }: Times, wanted: Date): string {
  const minutes = (at: string) => Math.round((Date.parse(at) - wanted.getTime()) / 60_000);
  if (minutes(start) > 0) return format(t.later, { time: durationText(minutes(start)) });
  if (minutes(end) < 0) return format(t.earlier, { time: durationText(-minutes(end)) });
  return t.onTime;
}

/** PRICE-3: пока место не выбрано, сумма может быть разной. */
export function priceText(free: number[], count: number): string {
  const { low, high } = priceRange(free, count);
  return low === high
    ? format(t.price, { sum: somoni(low) })
    : format(t.priceOr, { low: somoni(low), high: somoni(high) });
}

/** Диктуют и вставляют по-разному: «90 000 00 00», «+992 90…», «992-90…». null: не номер. */
export function toPhone(text: string): string | null {
  const digits = text.replace(/[\s()+-]/g, '');
  const [, own] = /^(?:992)?(\d{9})$/.exec(digits) ?? [];
  return own ? `+992${own}` : null;
}
