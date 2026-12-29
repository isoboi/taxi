import { useApi } from '@taxi/mobile';
import { requestListSchema } from '@taxi/shared';
import { useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';

/** Дольше не ждём: человек уже выбирает маршрут, уводить его с экрана нельзя. */
const WAIT_MS = 3000;

/** Есть активная поездка: приложение открывается на «Мои поездки». */
export function useStartScreen(): void {
  const api = useApi();
  const client = useQueryClient();
  const router = useRouter();
  const path = usePathname();
  const pathNow = useRef(path);
  useEffect(() => {
    pathNow.current = path;
  }, [path]);

  const checked = useRef(false);
  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    const startedAt = Date.now();
    client
      .fetchQuery({
        queryKey: ['requests', 'active'],
        queryFn: () => api.call(requestListSchema, 'GET', '/requests?scope=active'),
      })
      .then(({ items }) => {
        const isInTime = Date.now() - startedAt < WAIT_MS;
        if (items.length > 0 && isInTime && pathNow.current === '/') router.navigate('/trips');
      })
      // нет связи: остаёмся на первом экране, он сам об этом скажет
      .catch(() => undefined);
  }, [api, client, router]);
}
