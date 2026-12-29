import { Module } from '@nestjs/common';
import { DiskStorage, FileStorage } from './file-storage.js';

@Module({
  providers: [{ provide: FileStorage, useClass: DiskStorage }],
  exports: [FileStorage],
})
export class FilesModule {}
