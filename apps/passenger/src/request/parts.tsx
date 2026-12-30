import { format } from '@taxi/i18n';
import { ApiFailure, clock, MeetingPlace, useErrorText, useSeatNames } from '@taxi/mobile';
import { CAR_SEATS, type RequestView, somoni, type TripView } from '@taxi/shared';
import { Banner, Button, Row, Sheet, Txt, useMessages } from '@taxi/ui';
import { type ReactNode, useState } from 'react';
import type { RequestActions } from './use-request';

/** Общее для экранов 5, 6 и 7. */
export interface StageProps {
  request: RequestView;
  actions: RequestActions;
  isOffline: boolean;
  banner: ReactNode;
  onBack: () => void;
}

/** Место встречи и к какому времени прийти. */
export function TripPlace({ trip: { from, arriveBy } }: { trip: TripView }) {
  const { seat } = useMessages();
  return (
    <MeetingPlace
      from={from}
      hint={arriveBy ? format(seat.arriveBy, { time: clock(arriveBy) }) : undefined}
    />
  );
}

/** Кто едет, место и сумма этой заявки. */
export function SeatRows({ request }: { request: RequestView }) {
  const { request: t, booked, search } = useMessages();
  const seatNames = useSeatNames();
  const { rider, seats, price } = request;
  return (
    <>
      {rider && <Row label={t.rider} value={rider.name} />}
      <Row
        label={t.seats}
        value={seats.length === CAR_SEATS ? search.wholeCar : seatNames(seats, '\n')}
      />
      {price !== null && (
        <Row label={booked.sum} value={format(search.price, { sum: somoni(price) })} />
      )}
    </>
  );
}

interface CancelButtonProps {
  label: string;
  actions: RequestActions;
  disabled: boolean;
}

/** CANC-5: водителя нет, отмена всегда бесплатна. Отмену с водителем добавит T-306. */
export function CancelButton({ label, actions, disabled }: CancelButtonProps) {
  const { request: t } = useMessages();
  const errorText = useErrorText();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => {
    setOpen(false);
    setProblem(null);
  };
  const cancel = async () => {
    setProblem(null);
    try {
      await actions.cancel();
    } catch (error) {
      setProblem(errorText(error));
      // водитель взял группу в эту же секунду: покажем его экран
      if (error instanceof ApiFailure && error.code === 'TRIP_CHANGED') {
        await actions.view.refetch();
        close();
      }
    }
  };
  return (
    <>
      <Button variant="text" label={label} disabled={disabled} onPress={() => setOpen(true)} />
      <Sheet visible={open} title={t.cancelTitle} onClose={close}>
        {problem && <Banner text={problem} />}
        <Txt>{t.cancelText}</Txt>
        <Button label={t.keep} onPress={close} />
        <Button variant="danger" label={t.cancelYes} onPress={cancel} />
      </Sheet>
    </>
  );
}
