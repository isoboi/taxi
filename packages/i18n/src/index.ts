import ru from './ru.json' with { type: 'json' };
import tg from './tg.json' with { type: 'json' };

export const messages = { ru, tg };
export type Language = keyof typeof messages;
