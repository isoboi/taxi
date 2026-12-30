import { useSession } from '@taxi/mobile';
import type { PushData } from '@taxi/shared';
import { useRouter } from 'expo-router';

/** Нажали на уведомление: открываем то, о чём оно. «Назад» ведёт в «Мои поездки». */
export function useOpenNotification(): (data: PushData) => void {
  const router = useRouter();
  const signedIn = useSession().status === 'user';
  return ({ type, questionId, requestId }) => {
    // вход устарел: сначала войти, открывать пока нечего
    if (!signedIn) return;
    const isQuestion = type === 'ride_confirm' && questionId;
    const id = isQuestion ? questionId : requestId;
    if (!id) return;
    router.dismissTo('/trips');
    router.push({ pathname: isQuestion ? '/question/[id]' : '/request/[id]', params: { id } });
  };
}
