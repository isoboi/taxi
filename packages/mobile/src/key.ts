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

/** Тот же запрос ещё раз идёт с тем же ключом: ответ мог потеряться, а дело уже сделано. */
export function useRepeatKey(): (body: unknown) => string {
  const last = useRef({ text: '', key: '' });
  return (body) => {
    const text = JSON.stringify(body);
    if (last.current.text !== text) last.current = { text, key: newKey() };
    return last.current.key;
  };
}
