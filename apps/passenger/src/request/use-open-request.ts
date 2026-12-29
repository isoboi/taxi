import { useRouter } from 'expo-router';

/**
 * Заявка есть: поиск и выбор места позади больше не нужны. И стрелка, и системная «Назад»
 * ведут в «Мои поездки», а не обратно в список машин.
 */
export function useOpenRequest(): (id: string) => void {
  const router = useRouter();
  return (id) => {
    router.dismissTo('/trips');
    router.push({ pathname: '/request/[id]', params: { id } });
  };
}
