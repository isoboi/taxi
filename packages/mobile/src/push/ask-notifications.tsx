import { Button, Sheet, Txt, useMessages } from '@taxi/ui';
import { useApi } from '../app-provider';
import { usePushPermission } from './use-push-permission';

/** Окно телефона не объясняет, зачем уведомления, и второго раза может не быть: сначала своё. */
export function AskNotifications() {
  const { notify: t } = useMessages();
  const texts = t.ask[useApi().options.app];
  const { permission, ask, skip } = usePushPermission();
  if (!permission) return null;
  const { granted, canAsk, wasAsked } = permission;
  return (
    <Sheet
      visible={!granted && canAsk && !wasAsked}
      title={texts.title}
      onClose={() => void skip()}
    >
      <Txt>{texts.text}</Txt>
      <Button label={t.enable} onPress={ask} />
      <Button variant="text" label={t.notNow} onPress={skip} />
    </Sheet>
  );
}
