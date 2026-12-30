import ru from './admin.ru.json' with { type: 'json' };
import reasons from './decision-reasons.json' with { type: 'json' };

/**
 * Тексты админки, только русские (docs/09-admin.md). Отдельно от общих, чтобы не попадали
 * в телефоны.
 */
export const adminTexts = ru;

/**
 * Готовые причины. Модератор выбирает по-русски, а водитель получает на своём языке:
 * причину он видит дословно.
 */
export const decisionReasons = reasons;
