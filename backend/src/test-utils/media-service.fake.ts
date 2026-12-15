import type { Repository } from 'typeorm';
import type { MediaOutboxItem } from '../storage/entities/media-outbox-item.entity';
import { MediaService } from '../storage/media.service';
import { MemoryStorageDriver } from '../storage/memory-storage.driver';
import { StorageService } from '../storage/storage.service';

/**
 * `MediaService` REAL sobre un `MemoryStorageDriver` (R2 simulado) y una cola
 * de respaldo vacía (doble del repositorio). Para los specs que verifican que
 * un borrado llega al "bucket" y que un fallo remoto conserva la referencia.
 */
export function createMediaServiceKit(): {
  media: MediaService;
  driver: MemoryStorageDriver;
  /** Pone un objeto en el bucket simulado. */
  seed: (key: string) => void;
} {
  const driver = new MemoryStorageDriver();
  const queryBuilder = {
    delete: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 0 }),
  };
  const outbox = {
    createQueryBuilder: jest.fn(() => queryBuilder),
    findOne: jest.fn().mockResolvedValue(null),
  };
  const media = new MediaService(
    new StorageService(driver),
    outbox as unknown as Repository<MediaOutboxItem>,
  );
  return {
    media,
    driver,
    seed: (key) => {
      driver.objects.set(key, {
        body: Buffer.from('jpeg'),
        contentType: 'image/jpeg',
      });
    },
  };
}
