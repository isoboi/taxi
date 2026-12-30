import { format } from '@taxi/i18n';
import { clock, useErrorText } from '@taxi/mobile';
import type { QuestionView } from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  Choices,
  EmptyState,
  Header,
  Screen,
  Sheet,
  Skeleton,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useSum } from '../groups/parts';
import { useTrip } from '../trips/use-trips';
import { About, arriveBy, TimeLeft } from './about';
import { useAnswer } from './use-question';

const MINUTE_MS = 60_000;
const WAIT = /^wait_(\d+)$/;

interface ShortQuestionProps {
  question: QuestionView & { clockOffset: number };
  tripId: string;
  onRefresh: () => Promise<unknown>;
}

/** «Ехать ли с тремя» (SHORT-1, SHORT-6). Какие ответы возможны, решил сервер. */
export function ShortQuestion({ question, tripId, onRefresh }: ShortQuestionProps) {
  const { driverQuestion: t } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const answer = useAnswer();
  const trip = useTrip(tripId);
  const [choice, setChoice] = useState<string | null>(null);
  const [isRefusing, setRefusing] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const who = t.with[String(trip.data?.people) as keyof typeof t.with] as string | undefined;
  const variants = useVariants(question, who);
  const header = (
    <Header
      title={who ? format(t.short, { who }) : t.shortAny}
      onBack={() => router.dismissTo('/trips')}
    />
  );
  if (question.status !== 'open') return <Result question={question} tripId={tripId} />;
  // число людей в заголовке знает поездка. Не загрузилась: ответить можно и без него
  // isPending не подходит: после ошибки каждый новый запрос снова прятал бы варианты
  if (!trip.isFetched && trip.failureCount === 0)
    return (
      <Screen header={header}>
        <Skeleton height={220} />
      </Screen>
    );

  const send = async (value: string) => {
    setFailure(null);
    try {
      await answer(question.id, tripId, value);
    } catch (error) {
      setFailure(error);
    }
    setRefusing(false);
  };
  const chosen = variants.find(({ value }) => value === choice);
  return (
    <Screen
      header={header}
      banner={failure ? <Banner text={errorText(failure)} /> : undefined}
      footer={
        <BottomBar>
          <Button
            label={t.submit}
            disabled={!chosen}
            onPress={async () => {
              if (chosen) await send(chosen.value);
            }}
          />
          <Button variant="secondary" label={t.refuse} onPress={() => setRefusing(true)} />
        </BottomBar>
      }
    >
      <TimeLeft question={question} onEnd={() => void onRefresh()} />
      <Card>
        <Txt variant="heading">{t.choose}</Txt>
        <Choices label={t.choose} options={variants} value={choice} onChange={setChoice} />
        {chosen && <Txt accessibilityLiveRegion="polite">{chosen.text}</Txt>}
      </Card>
      <About question={question} tripId={tripId} />
      <Sheet visible={isRefusing} title={t.refuseTitle} onClose={() => setRefusing(false)}>
        <Txt>{t.refuseText}</Txt>
        <Button variant="danger" label={t.refuse} onPress={() => send('refuse')} />
        <Button variant="secondary" label={t.keep} onPress={() => setRefusing(false)} />
      </Sheet>
    </Screen>
  );
}

interface Variant {
  value: string;
  label: string;
  note?: string;
  text: string;
}

function useVariants(question: QuestionView, who: string | undefined): Variant[] {
  const { driverQuestion: t } = useMessages();
  const sum = useSum();
  const { options, price, surchargePrice } = question;
  return options.flatMap((value): Variant[] => {
    if (value === 'go')
      return [
        { value, label: who ? format(t.go, { who }) : t.goAny, note: sum(price), text: t.goText },
      ];
    if (value === 'surcharge' && surchargePrice !== null) {
      // SHORT-1: о доплате спрашивают только троих
      const each = sum((surchargePrice - price) / 3);
      return [
        {
          value,
          label: t.surcharge,
          note: sum(surchargePrice),
          text: format(t.surchargeText, { sum: each }),
        },
      ];
    }
    const departsAt = movedTo(question, value);
    if (!departsAt) return [];
    const time = clock(departsAt);
    return [{ value, label: format(t.wait, { time }), text: format(t.waitText, { time }) }];
  });
}

/** Выезд после «Подождать». Вопрос помнит прежнее время. */
function movedTo({ departsAt }: QuestionView, answer: string | null): string | null {
  const minutes = WAIT.exec(answer ?? '')?.[1];
  if (!departsAt || !minutes) return null;
  return new Date(Date.parse(departsAt) + Number(minutes) * MINUTE_MS).toISOString();
}

function Result({ question, tripId }: { question: QuestionView; tripId: string }) {
  const { driverQuestion: t, question: common, ride } = useMessages();
  const router = useRouter();
  const toTrips = () => router.dismissTo('/trips');
  const { status, answer, from } = question;
  const isAnswered = status === 'answered';
  const isMine = isAnswered && answer !== 'refuse';
  const moved = movedTo(question, answer);
  const result = !isAnswered
    ? { title: status === 'expired' ? common.expired : common.closed }
    : answer === 'refuse'
      ? { title: t.doneRefuse, text: t.doneRefuseText }
      : answer === 'surcharge'
        ? { title: t.doneSurcharge, text: t.doneSurchargeText }
        : moved
          ? {
              title: format(t.doneWait, { time: clock(moved) }),
              text: format(t.doneWaitText, { arrive: arriveBy({ departsAt: moved, from }) }),
            }
          : { title: format(t.doneGo, { arrive: arriveBy(question) }) };
  return (
    <Screen
      header={<Header title={t.shortAny} onBack={toTrips} />}
      footer={
        <BottomBar>
          {/* отказался или промолчал: поездка уже не его */}
          <Button
            label={isMine ? common.toTrip : ride.toTrips}
            onPress={() =>
              isMine
                ? router.replace({ pathname: '/trip/[id]', params: { id: tripId } })
                : toTrips()
            }
          />
        </BottomBar>
      }
    >
      <EmptyState {...result} />
    </Screen>
  );
}
