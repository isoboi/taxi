/**
 * Idempotency-Key. Чужой ключ сервер отклонит и чужой ответ не покажет, поэтому
 * достаточно, чтобы ключи не повторялись: секретом он не служит.
 */
export function newKey(): string {
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16),
  );
}
