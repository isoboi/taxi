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
    // почему новые поездки закрыты, видно на «Группах»
    if (type === 'driver_blocked' || type === 'driver_unblocked') return router.dismissTo('/');
    router.dismissTo('/trips');
    // потерянную поездку сервер уже не покажет
    if (!tripId || type === 'trip_lost') return;
    if (type !== 'driver_confirm' || !questionId)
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
