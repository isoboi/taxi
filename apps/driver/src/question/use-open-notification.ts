import { useSession } from '@taxi/mobile';
import type { OpenNotification } from '@taxi/mobile/push';
import { useRouter } from 'expo-router';

/** Нажали на уведомление: открываем то, о чём оно. */
export function useOpenNotification(): OpenNotification {
  const router = useRouter();
  const signedIn = useSession().status === 'user';
  return ({ type, questionId, tripId }, answer) => {
    // вход устарел: сначала войти, открывать пока нечего
    if (!signedIn) return;
    if (type.startsWith('document_')) return router.push('/documents');
    if (type === 'driver_blocked' || type === 'driver_unblocked') {
      router.dismissTo('/');
      if (type === 'driver_blocked') router.push('/blocked');
      return;
    }
    // отдельного экрана нет: комиссия видна у каждой группы (COM-6)
    if (type === 'commission_change') return router.dismissTo('/');
    if (type === 'group_ready') {
      router.dismissTo('/');
      if (tripId) router.push({ pathname: '/group/[id]', params: { id: tripId } });
      return;
    }
    router.dismissTo('/trips');
    // потерянную и переданную другому поездку сервер уже не покажет
    if (!tripId || type === 'trip_lost' || type === 'trip_reassigned') return;
    const isQuestion = type === 'driver_confirm' || type === 'short_trip';
    if (!isQuestion || !questionId)
      return router.push({ pathname: '/trip/[id]', params: { id: tripId } });
    router.push({ pathname: '/question/[id]', params: { id: questionId } });
    // CANC-20: «Не смогу» ведёт сразу к причине, «Назад» возвращает к вопросу
    if (answer === 'no')
      router.push({
        pathname: '/trip/[id]/cancel',
        params: { id: tripId, question: questionId },
      });
  };
}
