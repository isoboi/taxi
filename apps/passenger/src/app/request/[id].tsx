import { AskNotifications } from '@taxi/mobile/push';
import { RequestScreen } from '../../request/request-screen';

/** Заявка уже есть: теперь понятно, о чём сообщать, и можно спросить про уведомления. */
export default function Request() {
  return (
    <>
      <RequestScreen />
      <AskNotifications />
    </>
  );
}
