import { AskNotifications } from '@taxi/mobile/push';
import { TripsScreen } from '../../trips/trips-screen';

/** Кто отправил документы раньше, чем появились уведомления, видит вопрос о них здесь (REG-6). */
export default function Trips() {
  return (
    <>
      <TripsScreen />
      <AskNotifications />
    </>
  );
}
