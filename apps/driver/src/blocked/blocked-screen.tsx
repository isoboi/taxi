import { format } from '@taxi/i18n';
import { LoadFailed, useApi, useConfig, useLanguage } from '@taxi/mobile';
import { type Cancellations, cancellationsSchema } from '@taxi/shared';
import { Banner, Button, Card, Header, Screen, Skeleton, Txt, useMessages } from '@taxi/ui';
import { useQuery } from '@tanstack/react-query';
import { Redirect, useRouter } from 'expo-router';
import { useDriver } from '../documents/use-driver';
import { CallDispatcher, useBlockDate } from '../trips/cancel-screen';

/** Почему новые поездки закрыты и до какого дня (CANC-8). Взятые остаются (CANC-10). */
export function BlockedScreen() {
  const { driverBlocked: t, ride } = useMessages();
  const router = useRouter();
  const api = useApi();
  const date = useBlockDate();
  const dispatcher = useConfig().data?.dispatcherPhone;
  const { view } = useDriver();
  const history = useQuery({
    queryKey: ['driver', 'cancellations'],
    queryFn: () => api.call(cancellationsSchema, 'GET', '/driver/cancellations'),
  });
  // блокировку сняли или срок прошёл
  if (view.data && !view.data.blockedUntil) return <Redirect href="/" />;
  const error = view.data ? history.error : view.error;
  return (
    <Screen header={<Header title={t.title} onBack={() => router.dismissTo('/')} />}>
      {view.data?.blockedUntil && (
        <>
          <Banner text={format(t.until, { date: date(view.data.blockedUntil) })} />
          <Txt>{t.keep}</Txt>
        </>
      )}
      {error && !history.data ? (
        <LoadFailed
          error={error}
          onRetry={async () => {
            await Promise.all([view.refetch(), history.refetch()]);
          }}
        />
      ) : !history.data || !view.data ? (
        <Skeleton height={220} />
      ) : (
        <History items={history.data.items} />
      )}
      <CallDispatcher phone={dispatcher} />
      <Button variant="secondary" label={ride.toTrips} onPress={() => router.dismissTo('/trips')} />
    </Screen>
  );
}

function History({ items }: Cancellations) {
  const { driverBlocked: t, driverCancel, search } = useMessages();
  const { language } = useLanguage();
  const date = useBlockDate();
  if (items.length === 0) return null;
  return (
    <>
      <Txt variant="heading" accessibilityRole="header">
        {t.list}
      </Txt>
      {items.map(({ reason, comment, createdAt, from, to }) => (
        <Card key={createdAt}>
          <Txt variant="small" color="muted">
            {date(createdAt)}
          </Txt>
          <Txt variant="strong">
            {format(search.route, { from: from.city[language], to: to.city[language] })}
          </Txt>
          <Txt>{{ ...driverCancel, ...t }[reason]}</Txt>
          {comment && <Txt color="muted">{comment}</Txt>}
        </Card>
      ))}
    </>
  );
}
