import { SignedInScreen } from '@taxi/mobile';
import { forgetNotifications, NotificationsCard } from '@taxi/mobile/push';

export default function Profile() {
  return (
    <SignedInScreen onSignOut={() => void forgetNotifications()}>
      <NotificationsCard />
    </SignedInScreen>
  );
}
