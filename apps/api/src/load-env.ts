import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// .env лежит в корне репозитория. В Docker его нет: переменные передаёт compose.
// Уже заданные переменные файл не перезаписывает.
const file = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(file)) process.loadEnvFile(file);
