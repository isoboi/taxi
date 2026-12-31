import type { MatDialogRef } from '@angular/material/dialog';

/** Закрыть окно с ответом сервера. Пока ждём, нажатие мимо окна его не закроет. */
export async function closeWith<Result>(
  opened: MatDialogRef<unknown, Result>,
  work: () => Promise<Result>,
): Promise<void> {
  opened.disableClose = true;
  try {
    opened.close(await work());
  } finally {
    opened.disableClose = false;
  }
}
