/**
 * Прячет телефоны и пароли в адресах перед записью в журнал (docs/12-testing-security.md, раздел 4).
 * Это запасная защита: текст ошибки библиотеки может содержать данные запроса.
 */
export function redact(text: string): string {
  return text
    .replace(/(?<![\w-])\+?\d{9,15}(?![\w-])/g, (phone) => `***${phone.slice(-2)}`)
    .replace(/(\w+:\/\/[^\s:/@]*):[^\s@]+@/g, '$1:***@');
}
