import { useApi, useCatalog, useErrorText, useTexts } from '@taxi/mobile';
import { type GroupNotices, groupNoticesSchema } from '@taxi/shared';
import { Card, Toggle, Txt, useMessages } from '@taxi/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

const KEY = ['group-notices'];

/** DRV-18: о группах каких маршрутов писать. Не загрузилось: остальной профиль работает. */
export function GroupNoticesCard() {
  const { notify: t } = useMessages();
  const api = useApi();
  const client = useQueryClient();
  const texts = useTexts();
  const errorText = useErrorText();
  const routes = useCatalog().data?.routes;
  const notices = useQuery({
    queryKey: KEY,
    queryFn: () => api.call(groupNoticesSchema, 'GET', '/driver/group-notices'),
  }).data;
  const change = useMutation({
    mutationFn: ({ routeId, isOn }: { routeId: string; isOn: boolean }) =>
      api.call(groupNoticesSchema, 'PUT', `/driver/group-notices/${routeId}`, { isOn }),
    onSuccess: async (next: GroupNotices) => {
      // ответ, который собрали до нажатия, не должен прийти после него
      await client.cancelQueries({ queryKey: KEY });
      client.setQueryData(KEY, next);
    },
  });
  if (!routes || !notices) return null;
  return (
    <Card>
      <Txt variant="heading">{t.groupsTitle}</Txt>
      <Txt variant="small" color="muted">
        {t.groupsText}
      </Txt>
      {routes.map((route) => (
        <Toggle
          key={route.id}
          label={texts.route(route)}
          value={!notices.mutedRouteIds.includes(route.id)}
          disabled={change.isPending}
          onChange={(isOn) => change.mutate({ routeId: route.id, isOn })}
        />
      ))}
      {change.error && (
        <Txt variant="small" color="dangerText">
          {errorText(change.error)}
        </Txt>
      )}
    </Card>
  );
}
