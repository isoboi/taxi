import { PHOTO_SIDE } from '@taxi/shared';
import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { launchImageLibraryAsync } from 'expo-image-picker';

/** Сюда камера, галерея и сжатие кладут свои файлы. */
const FOLDERS = ['Camera', 'ImagePicker', 'ImageManipulator'];

/** Фото паспорта не должно оставаться в телефоне: ни после отправки, ни после закрытия. */
export function forgetPhotos(): void {
  for (const name of FOLDERS) {
    try {
      const folder = new Directory(Paths.cache, name);
      if (folder.exists) folder.delete();
    } catch {
      // файл ещё занят: удалим при следующем запуске
    }
  }
}

/** Меньше размер, быстрее уходит по слабой связи. HEIC с iPhone становится JPEG. */
export async function shrink(uri: string): Promise<string> {
  const context = ImageManipulator.manipulate(uri, { maxWidth: PHOTO_SIDE, maxHeight: PHOTO_SIDE });
  const image = await context.renderAsync();
  return (await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 })).uri;
}

/** null: человек закрыл галерею. */
export async function pickPhoto(): Promise<string | null> {
  const result = await launchImageLibraryAsync({ mediaTypes: 'images', quality: 1 });
  return result.canceled ? null : (result.assets[0]?.uri ?? null);
}

/** Имя файла с телефона не отправляем: в нём бывают дата и место. */
export function photoForm(uri: string, fields: Record<string, string | undefined>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) if (value) form.append(name, value);
  form.append('file', new File(uri));
  return form;
}
