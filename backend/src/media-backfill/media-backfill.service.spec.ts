import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { MemoryStorageDriver } from '../storage/memory-storage.driver';
import { StorageService } from '../storage/storage.service';
import { StorageUnavailableError } from '../storage/storage.types';
import { isObjectKey } from '../storage/object-keys';
import {
  MediaBackfillService,
  BACKFILL_BATCH_SIZE,
} from './media-backfill.service';
import {
  detectImageExtension,
  isAllowedLegacyProfileUrl,
  type ProfileImageDownloader,
} from './profile-image-downloader';

const ORG = '11111111-1111-4111-8111-111111111111';
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.from('imagen'),
]);
const JPEG_B64 = JPEG.toString('base64');

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

interface ImgRow {
  id: string;
  org: string | null;
  b64: string | null;
  key: string | null;
  at: Date;
}
interface PlateRow extends ImgRow {
  framePath: string | null;
}
interface UserRow {
  id: string;
  url: string | null;
  key: string | null;
  image: string | null;
}

/** BD en memoria que reconoce las consultas del servicio por su forma. */
class FakeDb {
  anomalies: ImgRow[] = [];
  passages: ImgRow[] = [];
  plates: PlateRow[] = [];
  users: UserRow[] = [];
  /** Se llama justo antes de un UPDATE `set` (simula otra instancia). */
  beforeSet: ((id: string) => void) | null = null;

  query = jest.fn(
    // `async` solo para devolver una promesa, como el cliente real.
    // eslint-disable-next-line @typescript-eslint/require-await
    async (rawSql: string, params: unknown[] = []): Promise<unknown[]> => {
      const sql = rawSql.replace(/\s+/g, ' ');
      const table = sql.includes('anomaly_events')
        ? this.anomalies
        : sql.includes('pedestrian_passages')
          ? this.passages
          : sql.includes('plate_detections')
            ? this.plates
            : null;
      if (sql.includes('full_frame_path = NULL')) {
        const dirty = this.plates.filter((p) => p.framePath !== null);
        dirty.forEach((p) => (p.framePath = null));
        return [{ n: dirty.length }];
      }
      if (sql.includes('FROM "user"')) {
        const [cursor, limit] = params as [string, number];
        return this.users
          .filter((u) => u.url !== null && u.key === null && u.id > cursor)
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .slice(0, limit)
          .map((u) => ({ id: u.id, url: u.url }));
      }
      if (sql.includes('UPDATE "user"')) {
        const [key, id, url] = params as [string, string, string];
        const user = this.users.find((u) => u.id === id);
        if (user && user.key === null && user.url === url) {
          user.key = key;
          user.url = null;
          if (user.image === url) user.image = null;
          return [{ n: 1 }];
        }
        return [{ n: 0 }];
      }
      if (!table) throw new Error(`consulta no reconocida: ${sql}`);
      if (sql.startsWith('SELECT')) {
        const [cursor, limit] = params as [string, number];
        return table
          .filter((r) => r.b64 !== null && r.id > cursor)
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .slice(0, limit)
          .map((r) => ({
            id: r.id,
            organizationId: r.org,
            b64: r.b64,
            at: r.at,
            existing: r.key,
          }));
      }
      if (
        sql.includes('"snapshotKey" = $1') ||
        sql.includes('"plateCropKey" = $1')
      ) {
        const [key, id] = params as [string, string];
        this.beforeSet?.(id);
        const row = table.find((r) => r.id === id);
        if (row && row.key === null && row.b64 !== null) {
          row.key = key;
          row.b64 = null;
          return [{ n: 1 }];
        }
        return [{ n: 0 }];
      }
      const [id] = params as [string];
      const row = table.find((r) => r.id === id);
      if (row && row.b64 !== null) {
        row.b64 = null;
        return [{ n: 1 }];
      }
      return [{ n: 0 }];
    },
  );
}

function build(db: FakeDb, downloader?: ProfileImageDownloader) {
  const driver = new MemoryStorageDriver();
  const put = jest.spyOn(driver, 'put');
  const service = new MediaBackfillService(
    db as unknown as DataSource,
    new StorageService(driver),
    { get: () => undefined } as unknown as ConfigService,
    downloader ?? {
      download: jest.fn(() =>
        Promise.resolve({ kind: 'permanent', reason: 'x' }),
      ),
    },
  );
  service.batchPauseMs = 0;
  return { service, driver, put };
}

const row = (n: number, over: Partial<ImgRow> = {}): ImgRow => ({
  id: uuid(n),
  org: ORG,
  b64: JPEG_B64,
  key: null,
  at: new Date('2026-11-03T10:00:00Z'),
  ...over,
});

describe('MediaBackfillService', () => {
  it('mueve las cuatro fuentes a R2, deja el origen en null y la segunda corrida no hace nada', async () => {
    const db = new FakeDb();
    db.anomalies = [row(1), row(2)];
    db.passages = [row(3)];
    db.plates = [
      { ...row(4), framePath: '/data/lpr/x.jpg' },
      {
        ...row(5, { b64: null }),
        framePath: 'https://res.cloudinary.com/x.jpg',
      },
    ];
    db.users = [
      {
        id: uuid(6),
        url: 'https://res.cloudinary.com/a/b.jpg',
        key: null,
        image: 'https://res.cloudinary.com/a/b.jpg',
      },
    ];
    const downloader: ProfileImageDownloader = {
      download: jest.fn(() =>
        Promise.resolve({
          kind: 'ok',
          bytes: JPEG,
          extension: 'jpg',
        }),
      ),
    };
    const { service, driver, put } = build(db, downloader);

    const first = await service.run();

    expect(first.anomalies.moved).toBe(2);
    expect(first.pedestrianPassages.moved).toBe(1);
    expect(first.plateCrops.moved).toBe(1);
    expect(first.profilePictures.moved).toBe(1);
    expect(first.fullFramePathsCleared).toBe(2);
    expect(first.retry).toBe(false);
    expect(
      db.anomalies.every((r) => r.b64 === null && isObjectKey(r.key)),
    ).toBe(true);
    expect(db.anomalies[0].key).toContain(`org/${ORG}/anomalies/2026/11/03/`);
    expect(db.users[0]).toMatchObject({ url: null, image: null });
    expect(isObjectKey(db.users[0].key)).toBe(true);
    expect(db.plates.every((p) => p.framePath === null)).toBe(true);
    expect(driver.objects.size).toBe(5);
    expect([...driver.objects.values()].every((o) => o.body.equals(JPEG))).toBe(
      true,
    );

    put.mockClear();
    const second = await service.run();
    expect(put).not.toHaveBeenCalled();
    expect(
      second.anomalies.moved +
        second.plateCrops.moved +
        second.profilePictures.moved,
    ).toBe(0);
    expect(second.fullFramePathsCleared).toBe(0);
    expect(driver.objects.size).toBe(5);
  });

  it('recorre más de un lote', async () => {
    const db = new FakeDb();
    db.anomalies = Array.from({ length: BACKFILL_BATCH_SIZE * 2 + 3 }, (_, i) =>
      row(i + 1),
    );
    const { service } = build(db);

    const report = await service.run();

    expect(report.anomalies.moved).toBe(BACKFILL_BATCH_SIZE * 2 + 3);
    expect(db.anomalies.every((r) => r.b64 === null)).toBe(true);
  });

  it('R2 caído a mitad de lote: no pierde datos, pide reintento y reanuda sin duplicar', async () => {
    const db = new FakeDb();
    db.anomalies = [row(1), row(2), row(3), row(4)];
    const { service, driver } = build(db);
    const realPut: MemoryStorageDriver['put'] = (key, body, contentType) =>
      MemoryStorageDriver.prototype.put.call(
        driver,
        key,
        body,
        contentType,
      ) as Promise<void>;
    let calls = 0;
    jest.spyOn(driver, 'put').mockImplementation((key, body, contentType) => {
      calls += 1;
      if (calls > 2) {
        return Promise.reject(
          new StorageUnavailableError('put', { name: 'Outage' }),
        );
      }
      return realPut(key, body, contentType);
    });

    const failed = await service.run();

    expect(failed.retry).toBe(true);
    expect(failed.anomalies.moved).toBe(2);
    expect(db.anomalies.filter((r) => r.b64 !== null)).toHaveLength(2);
    expect(
      db.anomalies.filter((r) => r.b64 !== null).every((r) => r.key === null),
    ).toBe(true);

    jest.spyOn(driver, 'put').mockImplementation(realPut);
    const resumed = await service.run();

    expect(resumed.retry).toBe(false);
    expect(resumed.anomalies.moved).toBe(2);
    expect(db.anomalies.every((r) => r.b64 === null && r.key !== null)).toBe(
      true,
    );
    expect(driver.objects.size).toBe(4);
  });

  it('si el UPDATE pierde la carrera borra el objeto recién subido', async () => {
    const db = new FakeDb();
    db.anomalies = [row(1)];
    db.beforeSet = (id) => {
      const target = db.anomalies.find((r) => r.id === id)!;
      target.key = `org/${ORG}/anomalies/2026/11/03/ganador.jpg`; // otra instancia ya la movió
    };
    const { service, driver } = build(db);

    const report = await service.run();

    expect(report.anomalies.lostRace).toBe(1);
    expect(report.anomalies.moved).toBe(0);
    expect(driver.objects.size).toBe(0);
  });

  it('carrera con la supresión: la detección se anonimizó (recorte vaciado) mientras se subía -> el objeto recién subido se borra, sin clave huérfana', async () => {
    const db = new FakeDb();
    db.plates = [{ ...row(1), framePath: null }];
    db.beforeSet = (id) => {
      // La supresión/retención anonimizó la fila: meta sin recorte, sin clave.
      db.plates.find((r) => r.id === id)!.b64 = null;
    };
    const { service, driver } = build(db);

    const report = await service.run();

    expect(report.plateCrops.moved).toBe(0);
    expect(report.plateCrops.lostRace).toBe(1);
    expect(driver.objects.size).toBe(0);
    expect(db.plates[0].key).toBeNull();
  });

  it('una fila que ya tenía clave solo se limpia, sin subir nada', async () => {
    const db = new FakeDb();
    db.anomalies = [row(1, { key: 'org/x/ya.jpg' })];
    const { service, put } = build(db);

    await service.run();

    expect(put).not.toHaveBeenCalled();
    expect(db.anomalies[0].b64).toBeNull();
    expect(db.anomalies[0].key).toBe('org/x/ya.jpg');
  });

  it('un base64 corrupto o sin condominio no atasca el lote: se omite y se conserva', async () => {
    const db = new FakeDb();
    db.anomalies = [
      row(1, { b64: 'esto-no-es-un-jpeg' }),
      row(2, { org: null }),
      row(3),
    ];
    const { service } = build(db);

    const report = await service.run();

    expect(report.anomalies).toMatchObject({ moved: 1, skipped: 2 });
    expect(db.anomalies[0].b64).toBe('esto-no-es-un-jpeg');
    expect(db.anomalies[1].b64).toBe(JPEG_B64);
    expect(db.anomalies[2].b64).toBeNull();
    expect(report.retry).toBe(false);
  });

  it('un origen vacío se limpia (no hay nada que mover)', async () => {
    const db = new FakeDb();
    db.passages = [row(1, { b64: '   ' })];
    const { service, put } = build(db);

    await service.run();

    expect(put).not.toHaveBeenCalled();
    expect(db.passages[0].b64).toBeNull();
  });

  describe('fotos de perfil', () => {
    const user: UserRow = {
      id: uuid(9),
      url: 'https://res.cloudinary.com/a.jpg',
      key: null,
      image: null,
    };

    it('descarga permanente (404): conserva la referencia y no pide reintento', async () => {
      const db = new FakeDb();
      db.users = [{ ...user }];
      const { service, driver } = build(db, {
        download: jest.fn(() =>
          Promise.resolve({
            kind: 'permanent',
            reason: 'HTTP 404',
          }),
        ),
      });

      const report = await service.run();

      expect(report.profilePictures.skipped).toBe(1);
      expect(report.retry).toBe(false);
      expect(db.users[0].url).toBe(user.url);
      expect(driver.objects.size).toBe(0);
    });

    it('descarga pasajera: conserva la referencia y pide reintento', async () => {
      const db = new FakeDb();
      db.users = [{ ...user }];
      const { service } = build(db, {
        download: jest.fn(() =>
          Promise.resolve({
            kind: 'transient',
            reason: 'TimeoutError',
          }),
        ),
      });

      const report = await service.run();

      expect(report.profilePictures.failed).toBe(1);
      expect(report.retry).toBe(true);
      expect(db.users[0].key).toBeNull();
    });

    it('carrera con la baja: la cuenta se anonimizó (URL legacy vaciada) durante la descarga -> el objeto subido se borra y no hay clave huérfana', async () => {
      const db = new FakeDb();
      db.users = [{ ...user }];
      const { service, driver } = build(db, {
        download: jest.fn(() => {
          // La baja corre mientras la descarga (hasta 10 s) está en vuelo.
          db.users[0].url = null;
          return Promise.resolve({
            kind: 'ok' as const,
            bytes: JPEG,
            extension: 'jpg' as const,
          });
        }),
      });

      await service.run();

      expect(db.users[0].key).toBeNull();
      expect(driver.objects.size).toBe(0);
    });

    it('la foto descargada se sube con su extensión real', async () => {
      const db = new FakeDb();
      db.users = [{ ...user }];
      const { service, driver } = build(db, {
        download: jest.fn(() =>
          Promise.resolve({
            kind: 'ok',
            bytes: Buffer.from('png'),
            extension: 'png',
          }),
        ),
      });

      await service.run();

      expect(db.users[0].key).toMatch(/^users\/.+\/profile\/.+\.png$/);
      expect(driver.objects.get(db.users[0].key!)?.contentType).toBe(
        'image/png',
      );
    });

    it('no loguea la URL ni la clave', async () => {
      const db = new FakeDb();
      db.users = [
        { ...user, url: 'https://res.cloudinary.com/secreto-personal.jpg' },
      ];
      const { service } = build(db, {
        download: jest.fn(() =>
          Promise.resolve({
            kind: 'permanent',
            reason: 'HTTP 404',
          }),
        ),
      });
      const warn = jest
        .spyOn(service['logger'], 'warn')
        .mockImplementation(() => undefined);

      await service.run();

      expect(JSON.stringify(warn.mock.calls)).not.toContain('secreto-personal');
    });
  });

  it('con otra corrida en curso no se solapa', async () => {
    const db = new FakeDb();
    db.anomalies = [row(1)];
    const { service } = build(db);
    const [a, b] = await Promise.all([service.run(), service.run()]);
    expect(a.anomalies.moved + b.anomalies.moved).toBe(1);
  });
});

describe('profile-image-downloader helpers', () => {
  it('solo https de res.cloudinary.com', () => {
    expect(
      isAllowedLegacyProfileUrl('https://res.cloudinary.com/x/y.jpg'),
    ).toBe(true);
    expect(isAllowedLegacyProfileUrl('http://res.cloudinary.com/x.jpg')).toBe(
      false,
    );
    expect(isAllowedLegacyProfileUrl('https://127.0.0.1/x.jpg')).toBe(false);
    expect(
      isAllowedLegacyProfileUrl('https://res.cloudinary.com.evil.test/x.jpg'),
    ).toBe(false);
    expect(
      isAllowedLegacyProfileUrl('https://user:pw@res.cloudinary.com/x.jpg'),
    ).toBe(false);
    expect(isAllowedLegacyProfileUrl('no es url')).toBe(false);
  });

  it('detecta el tipo por la firma', () => {
    expect(detectImageExtension(JPEG)).toBe('jpg');
    expect(
      detectImageExtension(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      ),
    ).toBe('png');
    expect(detectImageExtension(Buffer.from('RIFF1234WEBPxxxx'))).toBe('webp');
    expect(detectImageExtension(Buffer.from('<html>'))).toBeNull();
  });
});
