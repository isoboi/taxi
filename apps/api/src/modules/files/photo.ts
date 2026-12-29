import { PHOTO_SIDE } from '@taxi/shared';
import sharp from 'sharp';
import { AppError } from '../../common/app-error.js';

// файл присылает незнакомый человек: открываем только то, что делает камера телефона
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({
  operation: ['VipsForeignLoadJpeg', 'VipsForeignLoadPng', 'VipsForeignLoadWebp'],
});

/** Маленький файл может раскрыться в огромную картинку и занять всю память. */
const MAX_PIXELS = 60_000_000;

/**
 * Проверяет, что внутри правда картинка, и пересохраняет её. Место съёмки, модель телефона
 * и всё, что дописали к файлу, при этом пропадает.
 */
export async function toPhoto(file: Buffer | undefined): Promise<Buffer> {
  if (!file?.length) throw badFile('missing');
  try {
    return await sharp(file, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
      // поворот телефона записан в скрытых данных, а мы их стираем
      .autoOrient()
      .resize(PHOTO_SIDE, PHOTO_SIDE, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    throw badFile('not_an_image');
  }
}

const badFile = (code: string) => new AppError('VALIDATION', { fields: [{ path: 'file', code }] });
