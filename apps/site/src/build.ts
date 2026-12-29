import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import config from '../site.config.json' with { type: 'json' };
import { missing, renderPage, renderStyle } from './page.ts';

const dist = new URL('../dist/', import.meta.url);
const font = (file: string) =>
  fileURLToPath(import.meta.resolve(`@expo-google-fonts/onest/${file}`));

await rm(dist, { recursive: true, force: true });
await mkdir(new URL('tg/', dist), { recursive: true });
await writeFile(new URL('index.html', dist), renderPage('ru', config));
await writeFile(new URL('tg/index.html', dist), renderPage('tg', config));
const css = await readFile(new URL('style.css', import.meta.url), 'utf8');
await writeFile(new URL('style.css', dist), renderStyle(css));
await copyFile(font('400Regular/Onest_400Regular.ttf'), new URL('onest-400.ttf', dist));
await copyFile(font('700Bold/Onest_700Bold.ttf'), new URL('onest-700.ttf', dist));

const empty = missing(config);
if (empty.length > 0)
  console.warn(`До публикации заполнить в site.config.json: ${empty.join(', ')}`);
