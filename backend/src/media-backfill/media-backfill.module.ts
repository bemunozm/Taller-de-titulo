import { Module } from '@nestjs/common';
import { MediaBackfillService } from './media-backfill.service';
import {
  HttpsProfileImageDownloader,
  PROFILE_IMAGE_DOWNLOADER,
} from './profile-image-downloader';

/**
 * Traspaso idempotente de las imágenes legacy a Cloudflare R2. Temporal: se
 * elimina junto con las columnas legacy en un PR posterior. `StorageModule` es
 * global (StorageService) y el `DataSource` lo provee TypeOrmModule.
 */
@Module({
  providers: [
    MediaBackfillService,
    {
      provide: PROFILE_IMAGE_DOWNLOADER,
      useFactory: () => new HttpsProfileImageDownloader(),
    },
  ],
})
export class MediaBackfillModule {}
