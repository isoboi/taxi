import { LoadFailed, useCatalog, useConfig } from '@taxi/mobile';
import type { AppConfig, Route } from '@taxi/shared';
import { EmptyState, Screen, Skeleton, useMessages } from '@taxi/ui';
import type { ReactNode } from 'react';

interface CatalogGateProps {
  header: ReactNode;
  children: (ready: { config: AppConfig; routes: Route[]; first: Route }) => ReactNode;
}

/** Экран, которому нужны маршруты и настройки. */
export function CatalogGate({ header, children }: CatalogGateProps) {
  const { search, load } = useMessages();
  const config = useConfig();
  const catalog = useCatalog();
  const reload = async () => {
    await Promise.all([config.refetch(), catalog.refetch()]);
  };
  if (config.data && catalog.data) {
    const { routes } = catalog.data;
    const [first] = routes;
    if (first) return children({ config: config.data, routes, first });
    return (
      <Screen header={header}>
        <EmptyState title={search.noRoutes} action={{ label: load.retry, onPress: reload }} />
      </Screen>
    );
  }
  const error = config.error ?? catalog.error;
  return (
    <Screen header={header}>
      {error ? (
        <LoadFailed error={error} onRetry={reload} />
      ) : (
        <>
          <Skeleton height={148} />
          <Skeleton height={80} />
          <Skeleton height={190} />
        </>
      )}
    </Screen>
  );
}
