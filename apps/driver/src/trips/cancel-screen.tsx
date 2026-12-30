import { format } from '@taxi/i18n';
import { callPhone, LoadFailed, useConfig, useErrorText } from '@taxi/mobile';
import {
  type CancelTrip,
  driverCancelReasonSchema,
  serviceDay,
  type TripCancel,
} from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  Choices,
  EmptyState,
  Field,
  Header,
  Row,
  Screen,
  Skeleton,
  Txt,
  useMessages,
} from '@taxi/ui';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { z } from 'zod';
import { useDateText } from '../documents/use-date-text';
import { codeOf } from '../groups/use-groups';
import { useAnswer } from '../question/use-question';
import { useCancel } from './use-cancel';

const COMMENT_MAX = 300;
/** question: пришли с вопроса «Вы едете?», его время ещё идёт. */
const paramsSchema = z.object({ id: z.uuid(), question: z.uuid().optional() });

/** Водитель отменяет (CANC-9). */
export function CancelScreen() {
  const params = paramsSchema.safeParse(useLocalSearchParams());
  if (!params.success) return <Redirect href="/trips" />;
  return <Cancel {...params.data} />;
}

function Cancel({ id, question }: z.infer<typeof paramsSchema>) {
  const { driverCancel: t, ride } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const dispatcher = useConfig().data?.dispatcherPhone;
  const answer = useAnswer();
  const { preview, cancel } = useCancel(id);
  const [reason, setReason] = useState<CancelTrip['reason'] | null>(null);
  const [comment, setComment] = useState('');
  const [failure, setFailure] = useState<unknown>(null);
  const [done, setDone] = useState<TripCancel | null>(null);
  const toTrips = () => router.dismissTo('/trips');
  const back = () =>
    question
      ? router.dismissTo({ pathname: '/question/[id]', params: { id: question } })
      : router.dismissTo({ pathname: '/trip/[id]', params: { id } });
  if (done) return <Done result={done} onClose={toTrips} />;

  const problem = failure ?? preview.error;
  const code = codeOf(problem);
  // время вышло, пока выбирал причину, или поездку уже отдали другому
  if (code === 'TRIP_CLOSED' || code === 'NOT_FOUND')
    return (
      <Screen header={<Header title={t.title} onBack={toTrips} />}>
        <EmptyState title={t.tooLate} action={{ label: ride.toTrips, onPress: toTrips }} />
        <CallDispatcher phone={dispatcher} />
      </Screen>
    );
  const header = <Header title={t.title} onBack={back} />;
  if (!preview.data)
    return (
      <Screen header={header}>
        {preview.error ? (
          <LoadFailed
            error={preview.error}
            onRetry={async () => {
              await preview.refetch();
            }}
          />
        ) : (
          <Skeleton height={260} />
        )}
      </Screen>
    );

  const keep = async () => {
    setFailure(null);
    try {
      // время на ответ идёт: «Всё-таки еду» это и есть ответ (CANC-20)
      if (question) await answer(question, id, 'yes');
      back();
    } catch (error) {
      setFailure(error);
    }
  };
  const submit = async () => {
    if (!reason) return;
    setFailure(null);
    const text = comment.trim();
    try {
      setDone(await cancel({ reason, ...(reason === 'other' && text && { comment: text }) }));
    } catch (error) {
      setFailure(error);
    }
  };
  return (
    <Screen
      header={header}
      banner={problem ? <Banner text={errorText(problem)} /> : undefined}
      footer={
        <BottomBar>
          <Button label={t.keep} onPress={keep} />
          <Button variant="danger" label={t.submit} disabled={!reason} onPress={submit} />
        </BottomBar>
      }
    >
      <Consequences result={preview.data} />
      <Card>
        <Txt variant="heading" accessibilityRole="header">
          {t.reason}
        </Txt>
        <Choices
          label={t.reason}
          options={driverCancelReasonSchema.options.map((value) => ({ value, label: t[value] }))}
          value={reason}
          onChange={setReason}
        />
        {reason === 'other' && (
          <Field
            label={t.comment}
            value={comment}
            onChangeText={setComment}
            maxLength={COMMENT_MAX}
          />
        )}
      </Card>
    </Screen>
  );
}

/** Что будет с пассажирами и какая это отмена по счёту. */
function Consequences({ result: { number, blockedUntil } }: { result: TripCancel }) {
  const { driverCancel: t } = useMessages();
  const date = useBlockDate();
  if (number === null)
    return (
      <Card>
        <Txt>{t.notCounted}</Txt>
      </Card>
    );
  return (
    <>
      {blockedUntil && <Banner text={format(t.block, { date: date(blockedUntil) })} />}
      <Card>
        <Row label={t.number} value={String(number)} />
        <Txt>{t.riders}</Txt>
      </Card>
    </>
  );
}

function Done({ result, onClose }: { result: TripCancel; onClose: () => void }) {
  const { driverCancel: t, driverBlocked, ride } = useMessages();
  const router = useRouter();
  const date = useBlockDate();
  const { number, blockedUntil } = result;
  return (
    <Screen header={<Header title={t.done} onBack={onClose} />}>
      <EmptyState
        title={number === null ? t.notCounted : t.doneText}
        {...(blockedUntil && { text: format(t.blocked, { date: date(blockedUntil) }) })}
        action={{ label: ride.toTrips, onPress: onClose }}
      />
      {blockedUntil && (
        <Button
          variant="text"
          label={driverBlocked.more}
          onPress={() => {
            onClose();
            router.push('/blocked');
          }}
        />
      )}
    </Screen>
  );
}

export function CallDispatcher({ phone }: { phone: string | null | undefined }) {
  const { documents: t } = useMessages();
  // номера в настройках нет: звонить некуда
  if (!phone) return null;
  return <Button variant="secondary" label={t.callDispatcher} onPress={() => callPhone(phone)} />;
}

export function useBlockDate() {
  const dateText = useDateText();
  return (at: string) => dateText(serviceDay(new Date(at)));
}
