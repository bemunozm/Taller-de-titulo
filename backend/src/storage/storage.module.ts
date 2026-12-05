import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MediaOutboxItem } from './entities/media-outbox-item.entity';
import { LocalStorageDriver } from './local-storage.driver';
import { MediaOutboxDrainer } from './media-outbox-drainer.service';
import { MediaService } from './media.service';
import { R2StorageDriver, createR2Client } from './r2-storage.driver';
import { loadStorageConfig } from './storage.config';
import { StorageService } from './storage.service';
import { STORAGE_DRIVER, type StorageDriver } from './storage.types';

/**
 * Almacenamiento de imágenes (contrato `contracts/media-storage.json`).
 * Global: cualquier módulo inyecta `StorageService` / `MediaService` sin
 * importarlo. Con las cuatro `R2_*`, Cloudflare R2; sin ellas (solo fuera de
 * producción) un directorio local de desarrollo.
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([MediaOutboxItem])],
  providers: [
    {
      provide: STORAGE_DRIVER,
      inject: [ConfigService],
      useFactory: (config: ConfigService): StorageDriver => {
        const logger = new Logger('Storage');
        const settings = loadStorageConfig({
          get: (name) => config.get<string>(name),
        });
        if (settings.r2) {
          logger.log('Almacenamiento de imágenes: Cloudflare R2');
          return new R2StorageDriver(
            settings.r2.bucket,
            createR2Client(settings.r2),
          );
        }
        logger.warn(
          `#### R2 NO CONFIGURADO #### Las imágenes se guardan en un directorio LOCAL de desarrollo (${settings.localDir}) y se PIERDEN al reiniciar el contenedor. No usar en un servidor real.`,
        );
        return new LocalStorageDriver(settings.localDir);
      },
    },
    StorageService,
    MediaService,
    MediaOutboxDrainer,
  ],
  exports: [StorageService, MediaService],
})
export class StorageModule {}
