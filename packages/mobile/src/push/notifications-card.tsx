import { Button, Card, Row, Txt, useMessages } from '@taxi/ui';
import { Linking } from 'react-native';
import { usePushPermission } from './use-push-permission';

/** Для профиля: включены ли уведомления и как включить. */
export function NotificationsCard() {
  const { notify: t } = useMessages();
  const { permission, ask } = usePushPermission();
  if (!permission) return null;
  const { granted, canAsk } = permission;
  return (
    <Card>
      <Row label={t.title} value={granted ? t.on : t.off} />
      {!granted && (
        <>
          <Txt variant="small" color="muted">
            {t.offText}
          </Txt>
          <Button
            variant="secondary"
            label={t.enable}
            onPress={canAsk ? ask : () => Linking.openSettings()}
          />
        </>
      )}
    </Card>
  );
}
