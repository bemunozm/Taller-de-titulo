import { ServiceUnavailableException } from '@nestjs/common';
import { InMemoryMediaOutbox } from '../test-utils/media-outbox.double';
import {
  MEDIA_IN_FLIGHT_MAX_BYTES,
  MEDIA_IN_FLIGHT_MAX_ENTRIES,
  MEDIA_OUTBOX_MAX_BYTES,
  MEDIA_OUTBOX_MAX_ROWS,
  MEDIA_UPLOAD_TIMEOUT_MS,
  MediaService,
  type MediaImage,
} from './media.service';
import { MemoryStorageDriver } from './memory-storage.driver';
import { StorageService } from './storage.service';
import type { PutOptions } from './storage.types';

const KEY = 'org/o/plates/2026/12/04/u-crop.jpg';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02]);

async function bytesOf(image: MediaImage | null): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of image!.stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

describe('MediaService', () => {
  let driver: MemoryStorageDriver;
  let outbox: InMemoryMediaOutbox;
  let media: MediaService;

  beforeEach(() => {
    driver = new MemoryStorageDriver();
    outbox = new InMemoryMediaOutbox();
    media = new MediaService(new StorageService(driver), outbox.asRepository());
  });

  describe('storeImage (ingesta)', () => {
    it('R2 ok: sube con el plazo corto y no toca la cola', async () => {
      const put = jest.spyOn(driver, 'put');

      await expect(media.storeImage(KEY, JPEG)).resolves.toBe('stored');

      expect(put).toHaveBeenCalledWith(KEY, JPEG, 'image/jpeg', {
        timeoutMs: MEDIA_UPLOAD_TIMEOUT_MS,
      } satisfies PutOptions);
      expect(driver.objects.get(KEY)?.body).toEqual(JPEG);
      expect(outbox.rows).toHaveLength(0);
    });

    it('R2 caído: NO lanza, la imagen queda en la cola con su clave y bytes', async () => {
      driver.failing = true;

      await expect(media.storeImage(KEY, JPEG)).resolves.toBe('queued');

      expect(outbox.rows).toHaveLength(1);
      expect(outbox.rows[0]).toMatchObject({
        objectKey: KEY,
        contentType: 'image/jpeg',
        sizeBytes: JPEG.length,
      });
      expect(outbox.rows[0].body).toEqual(JPEG);
    });

    it('cola llena (filas): descarta y avisa en vez de crecer sin límite', async () => {
      driver.failing = true;
      jest.spyOn(outbox.repository, 'createQueryBuilder').mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({
          rows: String(MEDIA_OUTBOX_MAX_ROWS),
          bytes: '10',
        }),
      });

      await expect(media.storeImage(KEY, JPEG)).resolves.toBe('dropped');
      expect(outbox.rows).toHaveLength(0);
    });

    it('cola llena (bytes): descarta', async () => {
      driver.failing = true;
      jest.spyOn(outbox.repository, 'createQueryBuilder').mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({
          rows: '3',
          bytes: String(MEDIA_OUTBOX_MAX_BYTES),
        }),
      });

      await expect(media.storeImage(KEY, JPEG)).resolves.toBe('dropped');
    });

    it('R2 y la BD caídas: nunca lanza (el registro se guarda sin foto)', async () => {
      driver.failing = true;
      outbox.failInsert = true;

      await expect(media.storeImage(KEY, JPEG)).resolves.toBe('dropped');
    });
  });

  describe('readImage / resolveImage', () => {
    it('sirve desde R2', async () => {
      await driver.put(KEY, JPEG, 'image/jpeg');

      const image = await media.readImage(KEY);

      expect(image?.contentType).toBe('image/jpeg');
      expect(await bytesOf(image)).toEqual(JPEG);
    });

    it('una clave que aún está en la cola se sirve desde la cola (aunque R2 siga caído)', async () => {
      driver.failing = true;
      await media.storeImage(KEY, JPEG);

      const image = await media.readImage(KEY);

      expect(await bytesOf(image)).toEqual(JPEG);
      expect(image?.contentLength).toBe(JPEG.length);
    });

    it('inexistente = null; R2 caído = 503 (no se confunde con "no existe")', async () => {
      await expect(media.readImage(KEY)).resolves.toBeNull();

      driver.failing = true;
      await expect(media.readImage(KEY)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('un content-type que no es imagen se sirve como octet-stream (con nosniff en la respuesta)', async () => {
      await driver.put(KEY, Buffer.from('<html>'), 'text/html');

      expect((await media.readImage(KEY))?.contentType).toBe(
        'application/octet-stream',
      );
    });

    it('resolveImage: clave primero; si no hay objeto, la columna legacy (transición)', async () => {
      const legacy = JPEG.toString('base64');

      const viaLegacy = await media.resolveImage({
        key: null,
        legacyBase64: legacy,
      });
      expect(await bytesOf(viaLegacy)).toEqual(JPEG);
      expect(viaLegacy?.contentType).toBe('image/jpeg');

      const withPrefix = await media.resolveImage({
        legacyBase64: `data:image/jpeg;base64,${legacy}`,
      });
      expect(await bytesOf(withPrefix)).toEqual(JPEG);

      await driver.put(KEY, Buffer.from('nuevo'), 'image/jpeg');
      const viaKey = await media.resolveImage({
        key: KEY,
        legacyBase64: legacy,
      });
      expect(await bytesOf(viaKey)).toEqual(Buffer.from('nuevo'));

      const missingKeyFallsBack = await media.resolveImage({
        key: 'org/o/x/y.jpg',
        legacyBase64: legacy,
      });
      expect(await bytesOf(missingKeyFallsBack)).toEqual(JPEG);

      await expect(media.resolveImage({ key: null })).resolves.toBeNull();
    });
  });

  describe('deleteImage(s)', () => {
    it('borra el objeto y su fila de la cola', async () => {
      driver.failing = true;
      await media.storeImage(KEY, JPEG);
      driver.failing = false;
      await driver.put('otra', JPEG, 'image/jpeg');

      await expect(media.deleteImage(KEY)).resolves.toBe(true);

      expect(outbox.rows).toHaveLength(0);
      expect(driver.objects.has('otra')).toBe(true);
    });

    it('si R2 rechaza el borrado devuelve false y la clave en failed (el llamador conserva la referencia)', async () => {
      await driver.put(KEY, JPEG, 'image/jpeg');
      driver.failDeleteOf.add(KEY);

      await expect(media.deleteImage(KEY)).resolves.toBe(false);
      await expect(media.deleteImages([KEY, 'otra'])).resolves.toEqual({
        deleted: ['otra'],
        failed: [KEY],
      });
      expect(driver.objects.has(KEY)).toBe(true);
    });

    it('R2 caído: nada se da por borrado y no lanza', async () => {
      driver.failing = true;

      await expect(media.deleteImages(['a', 'b'])).resolves.toEqual({
        deleted: [],
        failed: ['a', 'b'],
      });
    });

    it('sin claves no hace nada; deduplica', async () => {
      await expect(media.deleteImages([])).resolves.toEqual({
        deleted: [],
        failed: [],
      });
      const spy = jest.spyOn(driver, 'deleteMany');
      await media.deleteImages(['a', 'a', '']);
      expect(spy).toHaveBeenCalledWith(['a']);
    });
  });
});

describe('MediaService.storeImageInBackground', () => {
  function build() {
    const driver = new MemoryStorageDriver();
    const outbox = new InMemoryMediaOutbox();
    const media = new MediaService(
      new StorageService(driver),
      outbox.asRepository(),
    );
    return { driver, outbox, media };
  }

  it('no espera a R2: devuelve la tarea sin bloquear; el objeto llega después', async () => {
    const { driver, media } = build();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    jest.spyOn(driver, 'put').mockImplementation(async (k, b, c) => {
      await gate;
      return MemoryStorageDriver.prototype.put.call(
        driver,
        k,
        b,
        c,
      ) as Promise<void>;
    });
    const onDropped = jest.fn().mockResolvedValue(undefined);

    const task = media.storeImageInBackground(KEY, JPEG, onDropped);

    expect(driver.objects.size).toBe(0);
    release();
    await task;
    expect(driver.objects.has(KEY)).toBe(true);
    expect(onDropped).not.toHaveBeenCalled();
  });

  it('R2 caído: queda en la cola y NO se invoca onDropped', async () => {
    const { driver, outbox, media } = build();
    driver.failing = true;
    const onDropped = jest.fn().mockResolvedValue(undefined);

    await media.storeImageInBackground(KEY, JPEG, onDropped);

    expect(outbox.rows).toHaveLength(1);
    expect(onDropped).not.toHaveBeenCalled();
  });

  it('ni R2 ni la cola: invoca onDropped; y nunca rechaza aunque onDropped falle', async () => {
    const { driver, outbox, media } = build();
    driver.failing = true;
    outbox.failInsert = true;
    const onDropped = jest.fn().mockRejectedValue(new Error('db down'));

    await expect(
      media.storeImageInBackground(KEY, JPEG, onDropped),
    ).resolves.toBeUndefined();
    expect(onDropped).toHaveBeenCalledTimes(1);
  });

  it('flushBackgroundUploads espera las subidas en vuelo', async () => {
    const { driver, media } = build();

    void media.storeImageInBackground(KEY, JPEG, jest.fn());
    await media.flushBackgroundUploads();

    expect(driver.objects.has(KEY)).toBe(true);
  });
});

describe('MediaService — lectura durante la subida en vuelo', () => {
  const uploadingSize = (media: MediaService): number =>
    (media as unknown as { uploading: Map<string, unknown> }).uploading.size;

  /** R2 lento: `put` espera a `release`. */
  function slowR2() {
    const driver = new MemoryStorageDriver();
    const outbox = new InMemoryMediaOutbox();
    const media = new MediaService(
      new StorageService(driver),
      outbox.asRepository(),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    jest.spyOn(driver, 'put').mockImplementation(async (k, b, c) => {
      await gate;
      return MemoryStorageDriver.prototype.put.call(
        driver,
        k,
        b,
        c,
      ) as Promise<void>;
    });
    return { driver, outbox, media, release: () => release() };
  }

  it('con R2 lento, una lectura inmediata devuelve los bytes (y no 404)', async () => {
    const { driver, media, release } = slowR2();

    const task = media.storeImageInBackground(KEY, JPEG, jest.fn());
    const image = await media.readImage(KEY);

    expect(driver.objects.size).toBe(0); // aún no está en R2
    expect(await bytesOf(image)).toEqual(JPEG);
    expect(image?.contentType).toBe('image/jpeg');
    expect(uploadingSize(media)).toBe(1);

    release();
    await task;
    // Terminada: el registro quedó vacío y se sirve de R2.
    expect(uploadingSize(media)).toBe(0);
    expect(await bytesOf(await media.readImage(KEY))).toEqual(JPEG);
    expect(driver.objects.has(KEY)).toBe(true);
  });

  it('resolveImage también la encuentra durante la subida', async () => {
    const { media, release } = slowR2();
    const task = media.storeImageInBackground(KEY, JPEG, jest.fn());

    expect(
      await bytesOf(await media.resolveImage({ key: KEY, legacyBase64: null })),
    ).toEqual(JPEG);

    release();
    await task;
  });

  it('R2 falla durante la subida: pasa a la cola, se sirve de la cola y el registro queda vacío', async () => {
    const driver = new MemoryStorageDriver();
    const outbox = new InMemoryMediaOutbox();
    const media = new MediaService(
      new StorageService(driver),
      outbox.asRepository(),
    );
    driver.failing = true;

    const task = media.storeImageInBackground(KEY, JPEG, jest.fn());
    // En vuelo: se sirve de memoria.
    expect(await bytesOf(await media.readImage(KEY))).toEqual(JPEG);
    await task;

    expect(uploadingSize(media)).toBe(0);
    expect(outbox.rows).toHaveLength(1);
    expect(await bytesOf(await media.readImage(KEY))).toEqual(JPEG);
  });

  it('sin fugas: tras éxito, R2 caído, cola llena o error, el registro queda vacío', async () => {
    const { driver, outbox, media } = (() => {
      const d = new MemoryStorageDriver();
      const o = new InMemoryMediaOutbox();
      return {
        driver: d,
        outbox: o,
        media: new MediaService(new StorageService(d), o.asRepository()),
      };
    })();

    await media.storeImage('a', JPEG);
    driver.failing = true;
    await media.storeImage('b', JPEG);
    outbox.failInsert = true;
    await media.storeImage('c', JPEG); // ni R2 ni cola: dropped

    expect(uploadingSize(media)).toBe(0);
    expect(
      (media as unknown as { uploadingBytes: number }).uploadingBytes,
    ).toBe(0);
  });

  it('el plazo de R2 acota el tiempo en el registro: put recibe timeoutMs', async () => {
    const { driver, media, release } = slowR2();
    const put = jest.spyOn(driver, 'put');
    const task = media.storeImage(KEY, JPEG);

    expect(put).toHaveBeenCalledWith(KEY, JPEG, 'image/jpeg', {
      timeoutMs: MEDIA_UPLOAD_TIMEOUT_MS,
    });
    release();
    await task;
  });

  it('tope de entradas: la subida excedente va directo a la cola, sin retenerse en memoria', async () => {
    const { outbox, media, release } = slowR2();
    const tasks: Array<Promise<unknown>> = [];
    for (let i = 0; i < MEDIA_IN_FLIGHT_MAX_ENTRIES; i++) {
      tasks.push(media.storeImage(`k${i}`, JPEG));
    }
    expect(uploadingSize(media)).toBe(MEDIA_IN_FLIGHT_MAX_ENTRIES);

    const extra = await media.storeImage('extra', JPEG);

    expect(extra).toBe('queued');
    expect(outbox.rows.map((r) => r.objectKey)).toEqual(['extra']);
    expect(uploadingSize(media)).toBe(MEDIA_IN_FLIGHT_MAX_ENTRIES);
    // Y se lee igual (desde la cola).
    expect(await bytesOf(await media.readImage('extra'))).toEqual(JPEG);

    release();
    await Promise.all(tasks);
    expect(uploadingSize(media)).toBe(0);
  });

  it('tope de bytes: una imagen que no cabe va directo a la cola', async () => {
    const { outbox, media, release } = slowR2();
    const big = Buffer.alloc(MEDIA_IN_FLIGHT_MAX_BYTES - 10, 1);
    const first = media.storeImage('big', big);

    const second = await media.storeImage('small', Buffer.alloc(64, 2));

    expect(second).toBe('queued');
    expect(outbox.rows.map((r) => r.objectKey)).toEqual(['small']);
    release();
    await first;
    expect(uploadingSize(media)).toBe(0);
  });
});
