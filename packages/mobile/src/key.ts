import { useRef } from 'react';

/**
 * Idempotency-Key. Чужой ключ сервер отклонит и чужой ответ не покажет, поэтому
 * достаточно, чтобы ключи не повторялись: секретом он не служит.
 */
export function newKey(): string {
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16),
  );
}

type Repeat = <Result>(body: unknown, request: (key: string) => Promise<Result>) => Promise<Result>;

/**
 * Тот же запрос ещё раз идёт с тем же ключом: ответ мог потеряться, а дело уже сделано.
 * Ответ пришёл: ключ забываем. Иначе такое же действие позже (второй раз отправить анкету)
 * сервер принял бы за повтор и вернул старый ответ, ничего не сделав.
 */
export function useRepeatKey(): Repeat {
  const last = useRef({ text: '', key: '' });
  return async (body, request) => {
    const text = JSON.stringify(body);
    if (last.current.text !== text) last.current = { text, key: newKey() };
    const { key } = last.current;
    const result = await request(key);
    if (last.current.key === key) last.current = { text: '', key: '' };
    return result;
  };
}
