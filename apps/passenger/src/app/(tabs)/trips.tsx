import { EmptyState, Header, Screen, useMessages } from '@taxi/ui';

/** Список поездок добавит T-209. */
export default function TripsScreen() {
  const { trips: t } = useMessages();
  return (
    <Screen header={<Header title={t.title} />}>
      <EmptyState title={t.emptyTitle} text={t.emptyText} />
    </Screen>
  );
}
