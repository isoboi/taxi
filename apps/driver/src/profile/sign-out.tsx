import { useApi } from '@taxi/mobile';
import { forgetNotifications } from '@taxi/mobile/push';
import { Button, useMessages } from '@taxi/ui';

export function SignOut() {
  const { login: t } = useMessages();
  const api = useApi();
  return (
    <Button
      variant="text"
      label={t.signOut}
      onPress={() => {
        void forgetNotifications();
        return api.signOut();
      }}
    />
  );
}
