import { format } from '@taxi/i18n';
import { clock, LoadFailed, MeetingPlace, useErrorText, useLanguage, useTexts } from '@taxi/mobile';
import { type GroupView, serviceDay } from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  Divider,
  EmptyState,
  Header,
  Row,
  Screen,
  Skeleton,
  Tag,
  Txt,
  useMessages,
} from '@taxi/ui';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { Fragment, useState } from 'react';
import { z } from 'zod';
import { useTrip } from '../trips/use-trips';
import { DriverClosed, isDriverClosed } from './closed';
import { CommissionRows, RiderLine, useSum, useTimeOn } from './parts';
import { codeOf, useGroup } from './use-groups';

/** Причину покажет сам экран, когда получит новые данные. */
const SHOWN_BY_VIEW = new Set(['GROUP_TAKEN', 'TRIP_CHANGED', 'TRIP_CLOSED', 'TIME_CONFLICT']);
/** Группы для этого водителя больше нет. */
const GONE = new Set(['TRIP_CLOSED', 'NOT_FOUND', 'FORBIDDEN']);

/** 3а. Состав группы и «Срочная поездка». */
export function GroupScreen() {
  const id = z.uuid().safeParse(useLocalSearchParams().id);
  if (!id.success) return <Redirect href="/" />;
  return <Group id={id.data} />;
}

function Group({ id }: { id: string }) {
  const { groups: t } = useMessages();
  const router = useRouter();
  const { view, accept } = useGroup(id);
  const { data, error, refetch } = view;
  const code = codeOf(error);
  const back = () => router.dismissTo('/');

  if (code === 'GROUP_TAKEN') return <Taken id={id} onBack={back} />;
  if (code && GONE.has(code)) return <Gone title={t.unavailable} onBack={back} />;
  const isClosed = isDriverClosed(error);
  if (data && !isClosed)
    return (
      <Composition
        group={data}
        error={error}
        onBack={back}
        onTake={async () => {
          await accept(data);
          router.replace({ pathname: '/trip/[id]', params: { id } });
        }}
        onRefused={refetch}
      />
    );
  return (
    <Screen header={<Header title={t.composition} onBack={back} />}>
      {isClosed ? (
        <DriverClosed error={error} />
      ) : error ? (
        <LoadFailed
          error={error}
          onRetry={async () => {
            await refetch();
          }}
        />
      ) : (
        <>
          <Skeleton height={120} />
          <Skeleton height={260} />
        </>
      )}
    </Screen>
  );
}

/** Группу взяли. Мог и он сам: ответ сервера тогда потерялся по дороге. */
function Taken({ id, onBack }: { id: string; onBack: () => void }) {
  const { groups: t, errors } = useMessages();
  const { data, error, refetch } = useTrip(id);
  if (data) return <Redirect href={{ pathname: '/trip/[id]', params: { id } }} />;
  if (codeOf(error) === 'NOT_FOUND') return <Gone title={errors.GROUP_TAKEN} onBack={onBack} />;
  return (
    <Screen header={<Header title={t.composition} onBack={onBack} />}>
      {error ? (
        <LoadFailed
          error={error}
          onRetry={async () => {
            await refetch();
          }}
        />
      ) : (
        <Skeleton height={120} />
      )}
    </Screen>
  );
}

function Gone({ title, onBack }: { title: string; onBack: () => void }) {
  const { groups: t } = useMessages();
  return (
    <Screen header={<Header title={t.composition} onBack={onBack} />}>
      <EmptyState
        title={title}
        text={t.otherGroups}
        action={{ label: t.toList, onPress: onBack }}
      />
    </Screen>
  );
}

interface CompositionProps {
  group: GroupView;
  /** Обновить не вышло: на экране последнее, что знаем. */
  error: unknown;
  onBack: () => void;
  onTake: () => Promise<void>;
  onRefused: () => Promise<unknown>;
}

function Composition({ group, error, onBack, onTake, onRefused }: CompositionProps) {
  const { groups: t, search, cars, ride } = useMessages();
  const { language } = useLanguage();
  const texts = useTexts();
  const errorText = useErrorText();
  const sum = useSum();
  const { from, to, departsAt, arriveBy, version, isFull, isUrgent, freeFrom, money } = group;
  const day = serviceDay(new Date(departsAt));
  const timeOn = useTimeOn(day);
  const [problem, setProblem] = useState<string | null>(null);
  const [seen, setSeen] = useState({ version, departsAt });
  // DRV-14: люди или время уже не те, что были, когда он открыл экран
  const isChanged = seen.version !== version || seen.departsAt !== departsAt;

  const take = async () => {
    setProblem(null);
    setSeen({ version, departsAt });
    try {
      await onTake();
    } catch (failure) {
      const code = codeOf(failure);
      if (!code || !SHOWN_BY_VIEW.has(code)) setProblem(errorText(failure));
      if (code !== 'OFFLINE') await onRefused();
    }
  };

  const text = problem ?? (error ? errorText(error) : null);
  const banner = text ? (
    <Banner text={text} />
  ) : freeFrom ? (
    <Banner text={format(t.conflict, { time: timeOn(freeFrom) })} />
  ) : (
    isChanged && <Banner tone="wait" text={t.changed} />
  );
  return (
    <Screen
      header={
        <Header
          title={isUrgent ? format(t.urgentTitle, { time: clock(arriveBy) }) : t.composition}
          subtitle={format(cars.routeDay, {
            route: format(search.route, { from: from.city[language], to: to.city[language] }),
            day: texts.date(day),
          })}
          onBack={onBack}
        />
      }
      banner={banner}
      footer={
        <BottomBar caption={t.youGet} value={sum(money.driver)}>
          <Button
            label={isUrgent ? t.takeUrgent : t.take}
            disabled={freeFrom !== null}
            onPress={take}
          />
          <Button variant="text" label={t.notFit} onPress={onBack} />
        </BottomBar>
      }
    >
      <Card>
        {isUrgent && (
          <>
            <Tag label={t.urgent} tone="error" />
            <Txt>{t.urgentText}</Txt>
          </>
        )}
        <Row label={ride.departure} value={clock(departsAt)} />
        {!isFull && (
          <Txt variant="small" color="muted">
            {t.mayChange}
          </Txt>
        )}
        <CommissionRows money={money} />
      </Card>
      <MeetingPlace from={from} hint={format(t.arriveBy, { time: clock(arriveBy) })} />
      <Card>
        {group.riders.map((rider, index) => (
          <Fragment key={rider.seats.join()}>
            {index > 0 && <Divider />}
            <RiderLine rider={rider} />
          </Fragment>
        ))}
      </Card>
    </Screen>
  );
}
