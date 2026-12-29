import { ApiFailure, useConfig, useErrorText } from '@taxi/mobile';
import { type RequestView, serviceDay, serviceMinutes, toTime } from '@taxi/shared';
import { Banner, Button, Sheet, Txt, useMessages } from '@taxi/ui';
import { useState } from 'react';
import { planFor } from '../search/plan';
import { TimePicker } from '../search/time-picker';
import { useNow } from '../search/use-now';
import type { RequestActions } from './use-request';
import { type Notice, useRefusal } from './use-refusal';

interface ChangeTimeSheetProps {
  request: RequestView;
  actions: RequestActions;
  onClose: () => void;
}

/** TIME-10: другое время в тот же день. */
export function ChangeTimeSheet({ request, actions, onClose }: ChangeTimeSheetProps) {
  const { request: t } = useMessages();
  const config = useConfig().data;
  const now = useNow();
  const errorText = useErrorText();
  const refusal = useRefusal();
  const [notice, setNotice] = useState<Notice | null>(null);
  const wantedAt = new Date(request.wantedAt);
  const day = serviceDay(wantedAt);
  const [choice, setChoice] = useState({
    time: serviceMinutes(wantedAt),
    shift: request.shift,
  });
  const plan = config && planFor({ ...choice, day, seats: request.seatsCount }, config, now);
  // время на этот день кончилось: planFor перешёл бы на завтра, а это уже новая заявка
  const isOver = plan !== undefined && plan.date !== day;

  const save = async () => {
    if (!plan) return;
    setNotice(null);
    try {
      await actions.changeTime({ time: toTime(plan.time), shift: choice.shift });
      onClose();
    } catch (error) {
      if (error instanceof ApiFailure && error.code === 'TRIP_CHANGED') {
        await actions.view.refetch();
        return onClose();
      }
      const isLost = error instanceof ApiFailure && error.code === 'OFFLINE';
      setNotice(isLost ? { text: errorText(error) } : refusal(error));
    }
  };

  return (
    <Sheet visible title={t.changeTime} onClose={onClose}>
      {notice && <Banner {...notice} />}
      {isOver && <Txt>{t.noTimeToday}</Txt>}
      {plan && config && !isOver && (
        <>
          <TimePicker
            plan={plan}
            config={config}
            shift={choice.shift}
            onChange={(part) => setChoice((old) => ({ ...old, ...part }))}
          />
          <Button label={t.save} onPress={save} />
        </>
      )}
    </Sheet>
  );
}
