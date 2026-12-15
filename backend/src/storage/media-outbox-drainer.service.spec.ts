import { InMemoryMediaOutbox } from '../test-utils/media-outbox.double';
import {
  MediaOutboxDrainer,
  OUTBOX_DRAIN_BATCH,
  OUTBOX_MAX_AGE_MS,
  outboxBackoffMs,
} from './media-outbox-drainer.service';
import { MediaService } from './media.service';
import { MemoryStorageDriver } from './memory-storage.driver';
import { StorageService } from './storage.service';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01]);
const NOW = new Date('2026-12-04T12:00:00Z');

function key(n: number): string {
  return `org/o/plates/2026/12/04/u${n}-crop.jpg`;
}

describe('MediaOutboxDrainer — cola de respaldo', () => {
  let driver: MemoryStorageDriver;
  let outbox: InMemoryMediaOutbox;
  let media: MediaService;
  let drainer: MediaOutboxDrainer;

  beforeEach(() => {
    driver = new MemoryStorageDriver();
    outbox = new InMemoryMediaOutbox();
    const storage = new StorageService(driver);
    media = new MediaService(storage, outbox.asRepository());
    drainer = new MediaOutboxDrainer(
      storage,
      outbox.asRepository(),
      outbox.asDataSource(),
    );
  });

  it('flujo completo: R2 cae -> la imagen se encola -> se lee de la cola -> R2 vuelve -> se drena -> se lee de R2', async () => {
    driver.failing = true;
    await expect(media.storeImage(key(1), JPEG)).resolves.toBe('queued');
    const whileQueued = await media.readImage(key(1));
    expect(whileQueued?.contentLength).toBe(JPEG.length);

    // R2 sigue caído: el ciclo falla, la fila se conserva con backoff.
    const failedCycle = await drainer.drainOnce(NOW);
    expect(failedCycle).toMatchObject({ uploaded: 0, failed: 1 });
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0].attempts).toBe(1);
    expect(outbox.rows[0].lastError).toContain('StorageUnavailableError');
    expect(outbox.rows[0].nextAttemptAt.getTime()).toBe(
      NOW.getTime() + outboxBackoffMs(1),
    );

    // R2 vuelve; antes del backoff no se reintenta...
    driver.failing = false;
    await expect(
      drainer.drainOnce(new Date(NOW.getTime() + 1_000)),
    ).resolves.toMatchObject({ uploaded: 0, failed: 0 });
    expect(driver.objects.has(key(1))).toBe(false);

    // ...pasado el backoff se sube y la fila desaparece.
    const later = new Date(NOW.getTime() + outboxBackoffMs(1) + 1);
    await expect(drainer.drainOnce(later)).resolves.toMatchObject({
      uploaded: 1,
      failed: 0,
    });
    expect(outbox.rows).toHaveLength(0);
    expect(driver.objects.get(key(1))?.body).toEqual(JPEG);
    expect((await media.readImage(key(1)))?.contentType).toBe('image/jpeg');
  });

  it('procesa por lotes acotados', async () => {
    driver.failing = true;
    for (let i = 0; i < OUTBOX_DRAIN_BATCH + 3; i++) {
      await media.storeImage(key(i), JPEG);
    }
    driver.failing = false;

    await expect(drainer.drainOnce(NOW)).resolves.toMatchObject({
      uploaded: OUTBOX_DRAIN_BATCH,
    });
    expect(outbox.rows).toHaveLength(3);
  });

  it('el arriendo impide que otra instancia tome una fila en curso', async () => {
    driver.failing = true;
    await media.storeImage(key(1), JPEG);
    driver.failing = false;

    // Tras el claim (sin subir aún) la fila queda arrendada hacia el futuro.
    const claimed = await (
      drainer as unknown as { claim: (now: Date) => Promise<unknown[]> }
    ).claim(NOW);
    expect(claimed).toHaveLength(1);
    await expect(
      (
        drainer as unknown as { claim: (now: Date) => Promise<unknown[]> }
      ).claim(NOW),
    ).resolves.toHaveLength(0);
  });

  it('carrera: una supresión borra la fila MIENTRAS el drenador sube -> el objeto recién subido se borra (no queda huérfano)', async () => {
    driver.failing = true;
    await media.storeImage(key(1), JPEG);
    driver.failing = false;
    jest.spyOn(driver, 'put').mockImplementation(async (k, b, c) => {
      // La supresión corre mientras la subida está en vuelo: borra la fila de la
      // cola y un objeto que aún no existe.
      await media.deleteImage(k);
      return MemoryStorageDriver.prototype.put.call(
        driver,
        k,
        b,
        c,
      ) as Promise<void>;
    });

    const report = await drainer.drainOnce(NOW);

    expect(report).toMatchObject({ uploaded: 0, discarded: 1 });
    expect(driver.objects.has(key(1))).toBe(false);
    expect(outbox.rows).toHaveLength(0);
  });

  it('descarta lo que lleva más de 30 días en cola (la retención ya lo habría borrado)', async () => {
    driver.failing = true;
    await media.storeImage(key(1), JPEG);
    outbox.rows[0].createdAt = new Date(NOW.getTime() - OUTBOX_MAX_AGE_MS - 1);
    driver.failing = false;

    await expect(drainer.drainOnce(NOW)).resolves.toMatchObject({
      expired: 1,
      uploaded: 0,
    });
    expect(outbox.rows).toHaveLength(0);
    expect(driver.objects.size).toBe(0);
  });

  it('backoff exponencial con tope de 1 hora', () => {
    expect(outboxBackoffMs(1)).toBe(30_000);
    expect(outboxBackoffMs(2)).toBe(60_000);
    expect(outboxBackoffMs(3)).toBe(120_000);
    expect(outboxBackoffMs(50)).toBe(60 * 60_000);
  });
});
