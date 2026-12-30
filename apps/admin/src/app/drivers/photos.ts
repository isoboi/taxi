import { signal } from '@angular/core';
import { errorText } from '../core/action';
import type { Api } from '../core/api';

export type Photo = { url: string } | { error: string } | 'loading';

/**
 * Открытые снимки одной анкеты. Каждый скачиваем один раз: в журнале остаётся то, что
 * сотрудник действительно смотрел, без повторов.
 */
export class Photos {
  private readonly all = signal<ReadonlyMap<string, Photo>>(new Map());
  private isClosed = false;

  constructor(private readonly api: Api) {}

  get(fileKey: string | null): Photo | undefined {
    return fileKey === null ? undefined : this.all().get(fileKey);
  }

  url(fileKey: string | null): string | null {
    const photo = this.get(fileKey);
    return typeof photo === 'object' && 'url' in photo ? photo.url : null;
  }

  async open(fileKey: string): Promise<void> {
    const known = this.get(fileKey);
    if (known === 'loading' || this.url(fileKey)) return;
    this.set(fileKey, 'loading');
    try {
      const url = URL.createObjectURL(await this.api.file(`/files/${fileKey}`));
      if (this.isClosed) URL.revokeObjectURL(url);
      else this.set(fileKey, { url });
    } catch (error) {
      this.set(fileKey, { error: errorText(error) });
    }
  }

  /** Паспорт не должен оставаться в памяти вкладки после того, как анкету закрыли. */
  close(): void {
    this.isClosed = true;
    for (const key of this.all().keys()) {
      const url = this.url(key);
      if (url) URL.revokeObjectURL(url);
    }
    this.all.set(new Map());
  }

  private set(fileKey: string, photo: Photo): void {
    if (!this.isClosed) this.all.update((all) => new Map(all).set(fileKey, photo));
  }
}
