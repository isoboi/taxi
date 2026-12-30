import { format } from '@taxi/i18n';
import { clock } from '@taxi/mobile';
import type { WaitingRider } from '@taxi/shared';
import { useMessages } from '@taxi/ui';

/** «Подходит с 08:00 до 10:00» */
export function useFits() {
  const { waiting: t } = useMessages();
  return ({ window }: Pick<WaitingRider, 'window'>) => {
    const [from, to] = [clock(window.start), clock(window.end)];
    return from === to ? format(t.fitsOnly, { time: from }) : format(t.fits, { from, to });
  };
}
