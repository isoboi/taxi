import { serviceMinutes, type Settings, toMinutes } from '@taxi/shared';

/** quiet_from позже quiet_to: ночь переходит через полночь. */
export function isNight(at: Date, { quiet_from, quiet_to }: Settings): boolean {
  const minutes = serviceMinutes(at);
  const [from, to] = [toMinutes(quiet_from), toMinutes(quiet_to)];
  return from <= to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}
