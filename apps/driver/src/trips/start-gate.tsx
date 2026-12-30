import { Screen, Skeleton } from '@taxi/ui';
import { usePathname, useRouter } from 'expo-router';
import { type ReactNode, useEffect, useRef } from 'react';
import { DocumentsScreen } from '../documents/documents-screen';
import { useDriver } from '../documents/use-driver';
import { useActiveTrips } from './use-trips';

/**
 * DRV-1: до одобрения виден только экран документов. Проверенный водитель, у которого закончился
 * документ или идёт новая проверка, вкладок не теряет: его ждут пассажиры взятой поездки.
 */
export function StartGate({ children }: { children: ReactNode }) {
  const { data, error } = useDriver().view;
  const active = useActiveTrips();
  const isBusy = (active.data?.items.length ?? 0) > 0;
  const isOpen = data?.status === 'approved' || isBusy;

  if ((!data && !error) || active.isPending)
    return (
      <Screen>
        <Skeleton height={148} />
        <Skeleton height={190} />
      </Screen>
    );
  if (!isOpen) return <DocumentsScreen />;
  return (
    <>
      {children}
      <StartOnTrips enabled={isBusy} />
    </>
  );
}

/** Есть активная поездка: приложение открывается на «Поездках». Только при запуске. */
function StartOnTrips({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const path = usePathname();
  const isStart = useRef(enabled && path === '/');
  useEffect(() => {
    if (!isStart.current) return;
    isStart.current = false;
    router.navigate('/trips');
  }, [router]);
  return null;
}
