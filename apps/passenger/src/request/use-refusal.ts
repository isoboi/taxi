import { format } from '@taxi/i18n';
import { ApiFailure, useConfig, useErrorText } from '@taxi/mobile';
import { serviceMinutes, toTime } from '@taxi/shared';
import { useMessages } from '@taxi/ui';
import { useRouter } from 'expo-router';
import { Linking } from 'react-native';
import { z } from 'zod';

export interface Notice {
  text: string;
  action?: { label: string; onPress: () => void };
}

const busySchema = z.object({ busy: z.object({ start: z.string(), end: z.string() }) });
export const clock = (at: string) => toTime(serviceMinutes(new Date(at)));

/** Почему сервер не принял заявку и что с этим сделать. */
export function useRefusal(): (error: unknown) => Notice {
  const { seat: t, errors, gallery } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const dispatcher = useConfig().data?.dispatcherPhone;
  return (error) => {
    const text = errorText(error);
    const code = error instanceof ApiFailure ? error.code : null;
    if (code === 'TIME_CONFLICT' && error instanceof ApiFailure) {
      const other = busySchema.safeParse(error.details);
      if (!other.success) return { text };
      const { start, end } = other.data.busy;
      const when = format(t.busy, { from: clock(start), to: clock(end) });
      return { text: `${errors.TIME_CONFLICT}. ${when}` };
    }
    if (code === 'TOO_MANY_REQUESTS_ACTIVE')
      return { text, action: { label: t.openTrips, onPress: () => router.dismissTo('/trips') } };
    if (code === 'PASSENGER_RESTRICTED' && dispatcher)
      return {
        text,
        action: {
          label: gallery.callDispatcher,
          onPress: () => void Linking.openURL(`tel:${dispatcher}`).catch(() => undefined),
        },
      };
    return { text };
  };
}
