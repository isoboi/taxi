import { format } from '@taxi/i18n';
import { clock, useErrorText, useLanguage } from '@taxi/mobile';
import type { RouteEnd, WaitingRider } from '@taxi/shared';
import { Banner, Button, Row, Sheet, Txt, useMessages } from '@taxi/ui';
import { useState } from 'react';
import { CommissionRows, RiderLine, useSum, useTimeOn } from '../groups/parts';
import { codeOf } from '../groups/use-groups';
import { useTake } from './use-waiting';
import { useFits } from './use-fits';

/** Взять этого пассажира больше нельзя. */
const GONE = new Set(['REQUEST_TAKEN', 'TRIP_CLOSED', 'NOT_FOUND', 'FORBIDDEN']);

interface TakeSheetProps {
  chosen: WaitingRider;
  /** Он же в свежем списке. Нет: взяли, отменил, или это мы сами взяли, а ответ потерялся. */
  current: WaitingRider | undefined;
  from: RouteEnd;
  date: string;
  isMoved: (rider: WaitingRider) => boolean;
  onRefresh: () => Promise<unknown>;
  onClose: () => void;
  onTaken: (tripId: string) => void;
}

const isSame = (a: WaitingRider, b: WaitingRider) =>
  a.tripId === b.tripId && a.departsAt === b.departsAt && a.price === b.price;

export function TakeSheet(props: TakeSheetProps) {
  const { chosen, current, from, date, isMoved, onRefresh, onClose, onTaken } = props;
  const { waiting: t, groups, errors } = useMessages();
  const { language } = useLanguage();
  const sum = useSum();
  const fits = useFits();
  const timeOn = useTimeOn(date);
  const errorText = useErrorText();
  const take = useTake();
  const [last, setLast] = useState(chosen);
  /** С чем он согласен: видел это, когда открыл окно или нажал кнопку. */
  const [seen, setSeen] = useState(chosen);
  const [problem, setProblem] = useState<string | null>(null);
  const [isGone, setGone] = useState(false);
  // пропал из списка: показываем, каким видели в последний раз
  if (current && current !== last) setLast(current);
  const rider = current ?? last;
  const { departsAt, freeFrom, isUrgent, money } = rider;
  const { place } = from;
  const arriveBy = new Date(Date.parse(departsAt) - place.arriveBeforeMin * 60_000).toISOString();

  const press = async () => {
    setProblem(null);
    setSeen(rider);
    try {
      onTaken(await take(rider));
    } catch (error) {
      const code = codeOf(error);
      if (code && GONE.has(code)) setGone(true);
      else if (code === 'TRIP_CHANGED') setProblem(t.changed);
      // с какого времени он свободен, скажет список, который тут же обновим
      else if (code !== 'TIME_CONFLICT') setProblem(errorText(error));
      if (code !== 'OFFLINE') await onRefresh();
    }
  };

  if (isGone)
    return (
      <Sheet visible title={errors.REQUEST_TAKEN} onClose={onClose}>
        <Button label={t.toList} onPress={onClose} />
      </Sheet>
    );
  return (
    <Sheet
      visible
      title={isUrgent ? format(groups.urgentTitle, { time: clock(arriveBy) }) : t.sheetTitle}
      onClose={onClose}
    >
      {problem ? (
        <Banner text={problem} />
      ) : freeFrom ? (
        <Banner text={format(groups.conflict, { time: timeOn(freeFrom) })} />
      ) : (
        !isSame(seen, rider) && <Banner tone="wait" text={t.changed} />
      )}
      <RiderLine rider={rider} />
      <Txt>{fits(rider)}</Txt>
      <Txt variant="heading">
        {format(isMoved(rider) ? t.moves : t.leaves, { time: clock(departsAt) })}
      </Txt>
      <Row label={t.place} value={place.name[language]} />
      <CommissionRows money={money} />
      <Row label={t.adds} value={sum(money.driver)} />
      <Txt variant="small" color="muted">
        {t.after}
      </Txt>
      <Button
        label={isUrgent ? groups.takeUrgent : t.confirm}
        disabled={freeFrom !== null}
        onPress={press}
      />
      <Button variant="text" label={groups.notFit} onPress={onClose} />
    </Sheet>
  );
}
