/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- matchers asimétricos de Jest (`expect.stringMatching`) son `any` */
import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { FaceIdentificationRecorder } from '../biometrics/face-identification.recorder';
import type { Camera } from '../cameras/entities/camera.entity';
import { headerJpeg } from '../test-utils/face-fixtures';
import type { TenantActor } from '../common/tenant/tenant-actor';
import {
  createCamerasRepositoryDouble,
  createPassagesRepositoryDouble,
} from '../test-utils/pedestrian-passages.doubles';
import type { CreatePedestrianPassageDto } from './dto/create-pedestrian-passage.dto';
import type { PedestrianPassage } from './entities/pedestrian-passage.entity';
import type { PedestrianPassageFaceShot } from './entities/pedestrian-passage-face-shot.entity';
import { PedestrianPassagesModule } from './pedestrian-passages.module';
import { PedestrianPassagesService } from './pedestrian-passages.service';
import type { MediaService } from '../storage/media.service';
import { MediaService as RealMediaService } from '../storage/media.service';
import { MemoryStorageDriver } from '../storage/memory-storage.driver';
import { StorageService } from '../storage/storage.service';
import type { MediaOutboxItem } from '../storage/entities/media-outbox-item.entity';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_A2 = 'a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2';
const CAM_SHADOW = 'dddddddd-cccc-4ccc-8ccc-cccccccccccc';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PASSAGE_1 = 'dddddddd-0000-4000-8000-000000000001';
const PASSAGE_2 = 'dddddddd-0000-4000-8000-000000000002';
const PASSAGE_3 = 'dddddddd-0000-4000-8000-000000000003';
const PASSAGE_B = 'dddddddd-0000-4000-8000-00000000000b';
const PASSAGE_LEGACY = 'dddddddd-0000-4000-8000-00000000000c';
const MISSING = 'dddddddd-0000-4000-8000-0000000000ff';
const SNAPSHOT = '/9j/AAAA';
const KEY_RE = new RegExp(
  `^org/${ORG_A}/pedestrian-passages/2026/12/04/[0-9a-f-]{36}[.]jpg$`,
);
const STORED_KEY = `org/${ORG_A}/pedestrian-passages/2026/12/04/eeeeeeee-0000-4000-8000-00000000000e.jpg`;

function passage(overrides: Partial<PedestrianPassage>): PedestrianPassage {
  return {
    id: PASSAGE_1,
    organizationId: ORG_A,
    cameraId: CAM_A,
    direction: 'entry',
    crossedAt: new Date('2026-12-04T10:00:00.000Z'),
    trackId: 1,
    confidence: 0.9,
    snapshotKey: STORED_KEY,
    snapshotJpegB64: null,
    faceKey: null,
    faceQuality: null,
    createdAt: new Date('2026-12-04T10:00:01.000Z'),
    ...overrides,
  };
}

const ROWS: PedestrianPassage[] = [
  passage({
    id: PASSAGE_1,
    direction: 'entry',
    crossedAt: new Date('2026-12-04T10:00:00.000Z'),
  }),
  passage({
    id: PASSAGE_2,
    direction: 'exit',
    cameraId: CAM_A2,
    crossedAt: new Date('2026-12-04T12:00:00.000Z'),
  }),
  passage({
    id: PASSAGE_3,
    direction: 'entry',
    crossedAt: new Date('2026-12-04T14:00:00.000Z'),
    snapshotKey: null,
    snapshotJpegB64: null,
  }),
  passage({
    id: PASSAGE_B,
    organizationId: ORG_B,
    cameraId: CAM_B,
    direction: 'exit',
    crossedAt: new Date('2026-12-04T13:00:00.000Z'),
  }),
];

const CAMERAS: Partial<Camera>[] = [
  {
    id: CAM_A,
    name: 'Acceso HD',
    mountPath: 'acceso-hd',
    organizationId: ORG_A,
    guardianFaceMode: 'bestshot',
    encryptedSourceUrl: 'cifrado-que-no-debe-salir',
  },
  {
    id: CAM_A2,
    name: 'Patio',
    mountPath: 'patio',
    organizationId: ORG_A,
    guardianFaceMode: 'off',
  },
  {
    id: CAM_SHADOW,
    name: 'Acceso sombra',
    mountPath: 'acceso-sombra',
    organizationId: ORG_A,
    guardianFaceMode: 'shadow',
  },
  { id: CAM_B, name: 'Portón B', mountPath: 'porton-b', organizationId: ORG_B },
  { id: 'legacy', name: 'Legacy', mountPath: 'legacy', organizationId: null },
];

function actor(overrides: Partial<TenantActor> = {}): TenantActor {
  return {
    userId: 'u-1',
    organizationId: ORG_A,
    isSuperAdmin: false,
    permissionNames: new Set(['detections.read', 'condominium.view-all']),
    familyId: null,
    ...overrides,
  };
}

const recorder = { record: jest.fn().mockResolvedValue(true) };
const shotsRepo = {
  insert: jest.fn().mockResolvedValue(undefined),
  delete: jest.fn().mockResolvedValue(undefined),
};
const RESIDENT = actor({ permissionNames: new Set(['detections.read']) });
const SUPER_ADMIN = actor({ organizationId: null, isSuperAdmin: true });

function dto(
  overrides: Partial<CreatePedestrianPassageDto> = {},
): CreatePedestrianPassageDto {
  return {
    cameraId: CAM_A,
    direction: 'entry',
    crossedAt: Date.parse('2026-12-04T23:40:00.000Z'),
    ...overrides,
  };
}

describe('PedestrianPassagesService', () => {
  let passages: ReturnType<typeof createPassagesRepositoryDouble>;
  let cameras: ReturnType<typeof createCamerasRepositoryDouble>;
  let service: PedestrianPassagesService;
  let faceFlag: string | undefined;
  const config = {
    get: () => faceFlag,
  } as unknown as ConfigService;
  const storeImage = jest.fn();
  const resolveImage = jest.fn();
  const storeImageInBackground = jest.fn();
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  let legacyRow: PedestrianPassage;

  beforeEach(() => {
    storeImage.mockReset().mockResolvedValue('stored');
    resolveImage.mockReset();
    shotsRepo.insert.mockReset().mockResolvedValue(undefined);
    shotsRepo.delete.mockReset().mockResolvedValue(undefined);
    // Como `MediaService.storeImageInBackground`: sube sin esperar y, si ni R2 ni
    // la cola la reciben (`dropped`), avisa para soltar la clave.
    storeImageInBackground
      .mockReset()
      .mockImplementation(
        (key: string, body: Buffer, onDropped: () => Promise<void>) =>
          (storeImage(key, body) as Promise<string>).then((outcome) =>
            outcome === 'dropped' ? onDropped() : undefined,
          ),
      );
    legacyRow = passage({
      id: PASSAGE_LEGACY,
      snapshotKey: null,
      snapshotJpegB64: SNAPSHOT,
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    passages = createPassagesRepositoryDouble(ROWS);
    cameras = createCamerasRepositoryDouble(CAMERAS);
    faceFlag = 'true';
    service = new PedestrianPassagesService(
      passages as unknown as Repository<PedestrianPassage>,
      cameras as unknown as Repository<Camera>,
      {
        storeImage,
        storeImageInBackground,
        resolveImage,
      } as unknown as MediaService,
      recorder as unknown as FaceIdentificationRecorder,
      config,
      shotsRepo as unknown as Repository<PedestrianPassageFaceShot>,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('createPassage (ingesta)', () => {
    it('guarda el paso con el condominio de la key y responde SOLO { id }', async () => {
      const result = await service.createPassage(
        dto({
          trackId: 12,
          confidence: 0.87,
          snapshot_jpeg_b64: SNAPSHOT,
        }),
        ORG_A,
      );

      expect(Object.keys(result)).toEqual(['id']);
      expect(passages.save).toHaveBeenCalledTimes(1);
      expect(passages.create).toHaveBeenCalledWith({
        organizationId: ORG_A,
        cameraId: CAM_A,
        direction: 'entry',
        crossedAt: new Date('2026-12-04T23:40:00.000Z'),
        trackId: 12,
        confidence: 0.87,
        snapshotKey: expect.stringMatching(KEY_RE),
        faceKey: null,
        faceQuality: null,
      });
      expect(passages.create.mock.calls[0][0]).not.toHaveProperty(
        'snapshotJpegB64',
      );
    });

    it('sube el JPEG a R2 con la clave del contrato (fecha UTC del cruce) y guarda esa clave', async () => {
      await service.createPassage(dto({ snapshot_jpeg_b64: SNAPSHOT }), ORG_A);
      await flush();

      const [key, bytes] = storeImage.mock.calls[0] as [string, Buffer];
      expect(key).toMatch(KEY_RE);
      expect(bytes.equals(Buffer.from(SNAPSHOT, 'base64'))).toBe(true);
      expect(passages.create).toHaveBeenCalledWith(
        expect.objectContaining({ snapshotKey: key }),
      );
    });

    it('imagen en la cola (queued): se guarda la clave igual; dropped: la fila suelta la clave', async () => {
      storeImage.mockResolvedValueOnce('queued');
      const queued = await service.createPassage(
        dto({ snapshot_jpeg_b64: SNAPSHOT }),
        ORG_A,
      );
      storeImage.mockResolvedValueOnce('dropped');
      const dropped = await service.createPassage(
        dto({ snapshot_jpeg_b64: SNAPSHOT }),
        ORG_A,
      );
      await flush();

      const row = (id: string) => passages.rows.find((r) => r.id === id);
      expect(row(queued.id)?.snapshotKey).toMatch(KEY_RE);
      expect(row(dropped.id)?.snapshotKey).toBeNull();
    });

    it('la respuesta NO espera a R2: con R2 colgado el paso se guarda y se responde igual', async () => {
      let release!: (outcome: string) => void;
      storeImage.mockReturnValueOnce(
        new Promise<string>((resolve) => (release = resolve)),
      );

      const result = await service.createPassage(
        dto({ snapshot_jpeg_b64: SNAPSHOT }),
        ORG_A,
      );

      expect(result.id).toBeDefined();
      expect(
        passages.rows.find((r) => r.id === result.id)?.snapshotKey,
      ).toMatch(KEY_RE);
      release('stored');
      await flush();
      expect(passages.update).not.toHaveBeenCalled();
    });

    it('lectura INMEDIATA tras la ingesta con R2 lento: el snapshot se sirve (no 404) y luego sale de R2', async () => {
      const driver = new MemoryStorageDriver();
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
      const real = new RealMediaService(new StorageService(driver), {
        findOne: () => Promise.resolve(null),
      } as unknown as Repository<MediaOutboxItem>);
      const slow = new PedestrianPassagesService(
        passages as unknown as Repository<PedestrianPassage>,
        cameras as unknown as Repository<Camera>,
        real,
        recorder as unknown as FaceIdentificationRecorder,
        config,
        shotsRepo as unknown as Repository<PedestrianPassageFaceShot>,
      );

      const { id } = await slow.createPassage(
        dto({ snapshot_jpeg_b64: SNAPSHOT }),
        ORG_A,
      );
      const key = passages.rows.find((r) => r.id === id)?.snapshotKey as string;

      expect(driver.objects.size).toBe(0);
      expect(await real.readImage(key)).not.toBeNull();
      release();
      await real.flushBackgroundUploads();
      expect(driver.objects.has(key)).toBe(true);
    });

    it('si guardar falla no se sube nada', async () => {
      passages.save.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.createPassage(dto({ snapshot_jpeg_b64: SNAPSHOT }), ORG_A),
      ).rejects.toThrow('db down');
      await flush();

      expect(storeImage).not.toHaveBeenCalled();
    });

    it('una imagen que no es JPEG o supera el tope -> 400 sin subir ni guardar', async () => {
      for (const bad of ['aGVsbG8=', `/9j/${'A'.repeat(3_000_000)}`]) {
        await expect(
          service.createPassage(dto({ snapshot_jpeg_b64: bad }), ORG_A),
        ).rejects.toThrow(BadRequestException);
      }
      expect(storeImage).not.toHaveBeenCalled();
      expect(passages.save).not.toHaveBeenCalled();
    });

    it('crossedAt (ms epoch) se guarda como Date: el MISMO instante, sin desfase de zona', async () => {
      const ms = Date.parse('2026-12-04T23:40:00.000Z');

      await service.createPassage(dto({ crossedAt: ms }), ORG_A);

      const created = passages.create.mock.calls[0][0] as {
        crossedAt: Date;
      };
      expect(created.crossedAt).toBeInstanceOf(Date);
      expect(created.crossedAt.getTime()).toBe(ms);
      expect(created.crossedAt.toISOString()).toBe('2026-12-04T23:40:00.000Z');
    });

    it('los opcionales ausentes (o null) se guardan como null', async () => {
      await service.createPassage(dto(), ORG_A);
      await service.createPassage(
        dto({ trackId: null, confidence: null, snapshot_jpeg_b64: null }),
        ORG_A,
      );

      for (const [created] of passages.create.mock.calls as Array<
        [Record<string, unknown>]
      >) {
        expect(created).toMatchObject({
          trackId: null,
          confidence: null,
          snapshotKey: null,
        });
      }
      expect(storeImage).not.toHaveBeenCalled();
    });

    describe('cameraId llega como UUID o como mountPath: se guarda el id REAL', () => {
      it.each([
        ['UUID', CAM_A],
        ['UUID con sufijo _guardia', `${CAM_A}_guardia`],
        ['mountPath', 'acceso-hd'],
        ['mountPath con sufijo _guardia', 'acceso-hd_guardia'],
      ])('%s', async (_name, cameraId) => {
        await service.createPassage(dto({ cameraId }), ORG_A);

        expect(passages.create).toHaveBeenCalledWith(
          expect.objectContaining({ cameraId: CAM_A }),
        );
      });

      it('resuelve acotado al condominio de la key y trae solo id y organizationId (nunca la URL RTSP cifrada)', async () => {
        await service.createPassage(dto({ cameraId: 'acceso-hd' }), ORG_A);

        expect(cameras.findOne).toHaveBeenCalledWith({
          where: [{ mountPath: 'acceso-hd', organizationId: ORG_A }],
          select: { id: true, organizationId: true, guardianFaceMode: true },
        });
        await service.createPassage(dto({ cameraId: CAM_A }), ORG_A);
        expect(cameras.findOne).toHaveBeenLastCalledWith({
          where: [
            { id: CAM_A, organizationId: ORG_A },
            { mountPath: CAM_A, organizationId: ORG_A },
          ],
          select: { id: true, organizationId: true, guardianFaceMode: true },
        });
      });

      it('solo se quita el sufijo _guardia del FINAL', async () => {
        await expect(
          service.createPassage(dto({ cameraId: 'a_guardia_b' }), ORG_A),
        ).rejects.toThrow(ForbiddenException);
        expect(cameras.findOne).toHaveBeenCalledWith(
          expect.objectContaining({
            where: [{ mountPath: 'a_guardia_b', organizationId: ORG_A }],
          }),
        );
      });
    });

    describe('cámara ajena al condominio de la key -> 403 sin guardar', () => {
      it.each([
        ['de otro condominio (UUID)', CAM_B],
        ['de otro condominio (mountPath)', 'porton-b'],
        ['de otro condominio con _guardia', `${CAM_B}_guardia`],
        ['inexistente', 'no-existe'],
        ['legacy sin condominio', 'legacy'],
      ])('%s', async (_name, cameraId) => {
        await expect(
          service.createPassage(dto({ cameraId }), ORG_A),
        ).rejects.toThrow(ForbiddenException);

        expect(passages.create).not.toHaveBeenCalled();
        expect(passages.save).not.toHaveBeenCalled();
      });

      it('la key de B no puede escribir en la cámara de A', async () => {
        await expect(
          service.createPassage(dto({ cameraId: CAM_A }), ORG_B),
        ).rejects.toThrow(ForbiddenException);
        expect(passages.save).not.toHaveBeenCalled();
      });

      it('inexistente y ajena responden igual (no revela qué cámaras existen)', async () => {
        const ajena = await service
          .createPassage(dto({ cameraId: CAM_B }), ORG_A)
          .catch((error: ForbiddenException) => error.getResponse());
        const inexistente = await service
          .createPassage(dto({ cameraId: 'no-existe' }), ORG_A)
          .catch((error: ForbiddenException) => error.getResponse());

        expect(ajena).toEqual(inexistente);
      });

      it('defensa: aunque el repositorio devolviera una cámara de otro condominio, 403', async () => {
        cameras.findOne.mockResolvedValueOnce({
          id: CAM_B,
          organizationId: ORG_B,
        });

        await expect(
          service.createPassage(dto({ cameraId: CAM_B }), ORG_A),
        ).rejects.toThrow(ForbiddenException);
        expect(passages.save).not.toHaveBeenCalled();
      });
    });

    it('si guardar falla, el error sube (no se traga) y no se responde un id', async () => {
      passages.save.mockRejectedValueOnce(new Error('BD caída'));

      await expect(service.createPassage(dto(), ORG_A)).rejects.toThrow(
        'BD caída',
      );
    });
  });

  describe('NO es el canal de anomalías: sin IA, sin WebSocket, sin notificaciones', () => {
    it('el servicio solo depende de los dos repositorios, del almacenamiento de imágenes y del guardado de la identidad en sombra (ni visión/IA ni gateway)', () => {
      const params = Reflect.getMetadata(
        'design:paramtypes',
        PedestrianPassagesService,
      ) as Array<{ name: string }>;

      expect(params.map((param) => param.name)).toEqual([
        'Repository',
        'Repository',
        'MediaService',
        'FaceIdentificationRecorder',
        'ConfigService',
        'Repository',
      ]);
    });

    it('el módulo no importa AnomaliesModule ni NotificationsModule ni registra servicios de IA/WebSocket', () => {
      const imports = Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        PedestrianPassagesModule,
      ) as Array<{ module?: { name: string }; name?: string }>;
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        PedestrianPassagesModule,
      ) as Array<{ name: string }>;

      const importNames = imports.map(
        (entry) => entry.module?.name ?? entry.name,
      );
      expect(importNames).not.toContain('AnomaliesModule');
      expect(importNames).not.toContain('NotificationsModule');
      expect(providers.map((provider) => provider.name)).toEqual([
        'PedestrianPassagesService',
      ]);
    });
  });

  describe('identificación facial en sombra (identity)', () => {
    const U1 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    const U2 = '8d1f7780-8536-41ef-955c-f18ad2a01bf8';
    const identity = (
      overrides: Record<string, unknown> = {},
    ): CreatePedestrianPassageDto['identity'] => ({
      userId: U1,
      candidateUserId: U1,
      score: 0.62,
      margin: 0.2,
      votes: 5,
      frames: 7,
      reason: 'identified',
      model: 'face-model',
      galleryVersion: 'v1',
      threshold: 0.4,
      minMargin: 0.05,
      ...overrides,
    });

    beforeEach(() => {
      recorder.record.mockClear();
      recorder.record.mockResolvedValue(true);
    });

    it('con la cámara en shadow guarda la identidad DESPUÉS del paso y con su id', async () => {
      const result = await service.createPassage(
        dto({ cameraId: CAM_SHADOW, identity: identity() }),
        ORG_A,
      );

      expect(result).toEqual({ id: expect.any(String) });
      expect(recorder.record).toHaveBeenCalledTimes(1);
      const [org, passageId, cameraId, stored] = recorder.record.mock
        .calls[0] as [string, string, string, Record<string, unknown>];
      expect(org).toBe(ORG_A);
      expect(passageId).toBe(result.id);
      expect(cameraId).toBe(CAM_SHADOW);
      expect(stored).toMatchObject({
        userId: U1,
        score: 0.62,
        reason: 'identified',
      });
      expect(stored).not.toHaveProperty('candidateUserId');
    });

    it.each(['off', 'bestshot'])(
      'con la cámara en %s la identidad se descarta en silencio y el paso se registra igual',
      async (_mode) => {
        const cameraId = _mode === 'off' ? CAM_A2 : CAM_A;

        const result = await service.createPassage(
          dto({ cameraId, identity: identity() }),
          ORG_A,
        );

        expect(result.id).toBeDefined();
        expect(recorder.record).not.toHaveBeenCalled();
      },
    );

    it('en una cámara que no es shadow no se valida la coherencia (no rompe un worker desfasado)', async () => {
      await expect(
        service.createPassage(
          dto({
            cameraId: CAM_A,
            identity: identity({ reason: 'low_score' }),
          }),
          ORG_A,
        ),
      ).resolves.toBeDefined();
    });

    it.each([
      ['userId con un motivo que no es identified', { reason: 'low_score' }],
      ['identified con candidato distinto', { candidateUserId: U2 }],
      ['identified sin userId', { userId: null, candidateUserId: null }],
    ])(
      'incoherencia (%s): 400 y NO se guarda ni el paso',
      async (_n, patch) => {
        const before = passages.save.mock.calls.length;

        await expect(
          service.createPassage(
            dto({ cameraId: CAM_SHADOW, identity: identity(patch) }),
            ORG_A,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(passages.save.mock.calls.length).toBe(before);
        expect(recorder.record).not.toHaveBeenCalled();
      },
    );

    it('con FACE_ENROLLMENT_ENABLED apagado la identidad NO se guarda aunque la cámara esté en shadow; el paso sí', async () => {
      faceFlag = 'false';

      const result = await service.createPassage(
        dto({ cameraId: CAM_SHADOW, identity: identity() }),
        ORG_A,
      );

      expect(result.id).toBeDefined();
      expect(recorder.record).not.toHaveBeenCalled();
    });

    it('con el interruptor apagado tampoco se valida la coherencia (se descarta en silencio)', async () => {
      faceFlag = undefined;

      await expect(
        service.createPassage(
          dto({
            cameraId: CAM_SHADOW,
            identity: identity({ reason: 'low_score' }),
          }),
          ORG_A,
        ),
      ).resolves.toBeDefined();
      expect(recorder.record).not.toHaveBeenCalled();
    });

    it.each([
      ['score bajo el umbral', { score: 0.3 }],
      ['margin bajo el mínimo', { margin: 0.01 }],
      ['score nulo', { score: null }],
      ['margin nulo', { margin: null }],
      ['votes 0', { votes: 0 }],
      ['votes mayor que frames', { votes: 8, frames: 7 }],
      ['sin mayoría estricta (votes*2 = frames)', { votes: 3, frames: 6 }],
    ])(
      'identified incoherente (%s): 400 y no se guarda ni el paso',
      async (_n, patch) => {
        const before = passages.save.mock.calls.length;

        await expect(
          service.createPassage(
            dto({ cameraId: CAM_SHADOW, identity: identity(patch) }),
            ORG_A,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(passages.save.mock.calls.length).toBe(before);
        expect(recorder.record).not.toHaveBeenCalled();
      },
    );

    it('aggregation topk/mean con votes 2 de frames 5 identificado: se guarda (201); con vote o sin aggregation: 400', async () => {
      for (const aggregation of ['topk', 'mean']) {
        await expect(
          service.createPassage(
            dto({
              cameraId: CAM_SHADOW,
              identity: identity({ votes: 2, frames: 5, aggregation }),
            }),
            ORG_A,
          ),
        ).resolves.toBeDefined();
      }
      for (const patch of [{ aggregation: 'vote' }, {}]) {
        await expect(
          service.createPassage(
            dto({
              cameraId: CAM_SHADOW,
              identity: identity({ votes: 2, frames: 5, ...patch }),
            }),
            ORG_A,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
    });

    it('el redondeo a 4 decimales del worker se tolera (score 0.39996 con umbral 0.4)', async () => {
      await expect(
        service.createPassage(
          dto({
            cameraId: CAM_SHADOW,
            identity: identity({ score: 0.39996, margin: 0.04996 }),
          }),
          ORG_A,
        ),
      ).resolves.toBeDefined();
    });

    it('un candidateUserId con otro motivo se DESCARTA (sin 400): no llega al guardado', async () => {
      await service.createPassage(
        dto({
          cameraId: CAM_SHADOW,
          identity: identity({
            userId: null,
            candidateUserId: U2,
            reason: 'low_score',
            score: 0.3,
          }),
        }),
        ORG_A,
      );

      const stored = recorder.record.mock.calls[0][3] as Record<
        string,
        unknown
      >;
      expect(stored).toMatchObject({
        userId: null,
        score: 0.3,
        reason: 'low_score',
      });
      expect(JSON.stringify(stored)).not.toContain(U2);
    });

    it('si guardar la identidad falla, el paso queda registrado igual', async () => {
      recorder.record.mockResolvedValue(false);

      await expect(
        service.createPassage(
          dto({ cameraId: CAM_SHADOW, identity: identity() }),
          ORG_A,
        ),
      ).resolves.toEqual({ id: expect.any(String) });
    });

    it('sin identity en una cámara shadow: solo el paso', async () => {
      await service.createPassage(dto({ cameraId: CAM_SHADOW }), ORG_A);

      expect(recorder.record).not.toHaveBeenCalled();
    });

    it('shadow también adjunta el recorte del rostro (captura rostro)', async () => {
      const FACE_JPEG = '/9j/BBBB';
      await service.createPassage(
        dto({
          cameraId: CAM_SHADOW,
          face_jpeg_b64: FACE_JPEG,
          face_quality: 0.5,
        }),
        ORG_A,
      );

      const created = passages.create.mock.calls.at(-1)?.[0] as {
        faceKey: string | null;
      };
      expect(created.faceKey).toMatch(/-face[.]jpg$/);
    });
  });

  describe('las lecturas del paso NO exponen la identificación en sombra', () => {
    const ALLOWED_KEYS = [
      'cameraId',
      'cameraName',
      'crossedAt',
      'direction',
      'faceQuality',
      'hasFace',
      'hasSnapshot',
      'id',
    ];

    it('listado y detalle traen exactamente las claves de siempre (ni la persona, ni un puntaje, ni un booleano de identidad)', async () => {
      const page = await service.findAllForActor(actor());
      const detail = await service.findOneForActor(PASSAGE_1, actor());

      for (const item of [...page.items, detail]) {
        expect(Object.keys(item).sort()).toEqual(ALLOWED_KEYS);
      }
      const serialized = JSON.stringify([page, detail]);
      expect(serialized).not.toMatch(
        /identity|identif|matched|candidate|score|margin|galleryVersion|reviewOutcome/i,
      );
    });

    it('las estadísticas son solo { entries, exits }', async () => {
      const stats = await service.statsForActor(actor(), {
        from: '2026-12-04T00:00:00.000Z',
        to: '2026-12-05T00:00:00.000Z',
      });

      expect(Object.keys(stats).sort()).toEqual(['entries', 'exits']);
    });
  });

  describe('findAllForActor (GET /pedestrian-passages)', () => {
    it('del condominio del actor, del más nuevo al más antiguo, con total', async () => {
      const page = await service.findAllForActor(actor());

      expect(page.total).toBe(3);
      expect(page.items.map((item) => item.id)).toEqual([
        PASSAGE_3,
        PASSAGE_2,
        PASSAGE_1,
      ]);
      expect(passages.findAndCount).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { organizationId: ORG_A },
          order: { crossedAt: 'DESC', id: 'DESC' },
          take: 50,
          skip: 0,
        }),
      );
    });

    it('items según read.listItem del contrato: id, cameraId, cameraName, direction, crossedAt ISO; SIN foto', async () => {
      const page = await service.findAllForActor(actor());

      expect(page.items[2]).toEqual({
        id: PASSAGE_1,
        cameraId: CAM_A,
        cameraName: 'Acceso HD',
        direction: 'entry',
        crossedAt: '2026-12-04T10:00:00.000Z',
        hasSnapshot: true,
        hasFace: false,
        faceQuality: null,
      });
      expect(page.items[1].cameraName).toBe('Patio');
      for (const item of page.items) {
        expect(Object.keys(item).sort()).toEqual([
          'cameraId',
          'cameraName',
          'crossedAt',
          'direction',
          'faceQuality',
          'hasFace',
          'hasSnapshot',
          'id',
        ]);
      }
      expect(JSON.stringify(page)).not.toContain(SNAPSHOT);
      // El SELECT tampoco la trae de la BD (cada fila pesa decenas de KB).
      const { select } = passages.findAndCount.mock.calls[0][0] as {
        select: Record<string, boolean>;
      };
      expect(select).not.toHaveProperty('snapshotJpegB64');
      expect(select).not.toHaveProperty('snapshotKey');
    });

    it('hasSnapshot: clave de R2 -> true, base64 heredado -> true, sin foto -> false', async () => {
      passages.rows.push(legacyRow);

      const page = await service.findAllForActor(actor());
      const byId = new Map(page.items.map((item) => [item.id, item]));

      expect(byId.get(PASSAGE_1)?.hasSnapshot).toBe(true);
      expect(byId.get(PASSAGE_LEGACY)?.hasSnapshot).toBe(true);
      expect(byId.get(PASSAGE_3)?.hasSnapshot).toBe(false);
    });

    it('la presencia se calcula por ids de la página, sin traer la foto ni exponer clave/base64', async () => {
      passages.rows.push(legacyRow);

      const page = await service.findAllForActor(actor());

      const [[options]] = passages.find.mock.calls as Array<
        [{ select: Record<string, boolean>; where: unknown }]
      >;
      expect(options.select).toEqual({ id: true });
      const json = JSON.stringify(page);
      expect(json).not.toContain('snapshotKey');
      expect(json).not.toContain('snapshotJpegB64');
      expect(json).not.toContain(SNAPSHOT);
      expect(json).not.toContain(STORED_KEY);
    });

    it('página vacía: no hace la consulta de presencia', async () => {
      await service.findAllForActor(actor({ organizationId: ORG_B }), {
        cameraId: CAM_A,
      });

      expect(passages.find).not.toHaveBeenCalled();
    });

    it('los nombres de cámara se piden en UNA consulta y solo id y name (nunca la URL RTSP)', async () => {
      await service.findAllForActor(actor());

      expect(cameras.find).toHaveBeenCalledTimes(1);
      expect(cameras.find).toHaveBeenCalledWith(
        expect.objectContaining({ select: { id: true, name: true } }),
      );
      expect(
        JSON.stringify(await service.findAllForActor(actor())),
      ).not.toContain('cifrado-que-no-debe-salir');
    });

    it('una página vacía no consulta nombres', async () => {
      await service.findAllForActor(actor(), {
        direction: 'exit',
        cameraId: CAM_A,
      });

      expect(cameras.find).not.toHaveBeenCalled();
    });

    it('si la cámara ya no existe, cameraName es null (el listado no se cae)', async () => {
      cameras.rows.length = 0;

      const page = await service.findAllForActor(actor());

      expect(page.items.every((item) => item.cameraName === null)).toBe(true);
    });

    describe('filtros', () => {
      it('cameraId', async () => {
        const page = await service.findAllForActor(actor(), {
          cameraId: CAM_A2,
        });

        expect(page.items.map((item) => item.id)).toEqual([PASSAGE_2]);
        expect(page.total).toBe(1);
      });

      it('direction', async () => {
        const page = await service.findAllForActor(actor(), {
          direction: 'entry',
        });

        expect(page.items.map((item) => item.id)).toEqual([
          PASSAGE_3,
          PASSAGE_1,
        ]);
        expect(page.total).toBe(2);
      });

      it('from y to son inclusivos', async () => {
        const page = await service.findAllForActor(actor(), {
          from: '2026-12-04T10:00:00.000Z',
          to: '2026-12-04T12:00:00.000Z',
        });

        expect(page.items.map((item) => item.id)).toEqual([
          PASSAGE_2,
          PASSAGE_1,
        ]);
      });

      it('solo from / solo to', async () => {
        const desde = await service.findAllForActor(actor(), {
          from: '2026-12-04T12:00:00.000Z',
        });
        const hasta = await service.findAllForActor(actor(), {
          to: '2026-12-04T10:00:00.000Z',
        });

        expect(desde.items.map((item) => item.id)).toEqual([
          PASSAGE_3,
          PASSAGE_2,
        ]);
        expect(hasta.items.map((item) => item.id)).toEqual([PASSAGE_1]);
      });

      it('interpreta el desfase horario (+03:00 = 3 h antes en UTC)', async () => {
        const page = await service.findAllForActor(actor(), {
          from: '2026-12-04T13:00:00+03:00', // 10:00Z
          to: '2026-12-04T13:00:00+03:00',
        });

        expect(page.items.map((item) => item.id)).toEqual([PASSAGE_1]);
      });

      it('combinados', async () => {
        const page = await service.findAllForActor(actor(), {
          direction: 'entry',
          cameraId: CAM_A,
          from: '2026-12-04T11:00:00.000Z',
        });

        expect(page.items.map((item) => item.id)).toEqual([PASSAGE_3]);
      });

      it('from posterior a to -> 400', async () => {
        await expect(
          service.findAllForActor(actor(), {
            from: '2026-12-05T00:00:00.000Z',
            to: '2026-12-04T00:00:00.000Z',
          }),
        ).rejects.toThrow(BadRequestException);
      });

      it('un filtro de cámara de OTRO condominio no devuelve nada (el alcance manda)', async () => {
        const page = await service.findAllForActor(actor(), {
          cameraId: CAM_B,
        });

        expect(page).toEqual({ items: [], total: 0 });
      });
    });

    describe('paginación (misma que GET /anomalies)', () => {
      it('limit y offset', async () => {
        const page = await service.findAllForActor(actor(), {
          limit: 1,
          offset: 1,
        });

        expect(page.items.map((item) => item.id)).toEqual([PASSAGE_2]);
        expect(page.total).toBe(3);
      });

      it('limit por defecto 50 y tope 100 aunque el DTO se saltara', async () => {
        await service.findAllForActor(actor());
        await service.findAllForActor(actor(), { limit: 1000 });

        expect(passages.findAndCount.mock.calls[0][0]).toMatchObject({
          take: 50,
        });
        expect(passages.findAndCount.mock.calls[1][0]).toMatchObject({
          take: 100,
        });
      });
    });

    describe('alcance por condominio', () => {
      it('un residente (detections.read sin condominium.view-all) no ve nada y no se consulta', async () => {
        await expect(service.findAllForActor(RESIDENT)).resolves.toEqual({
          items: [],
          total: 0,
        });
        expect(passages.findAndCount).not.toHaveBeenCalled();
      });

      it('el condominio B no ve los de A', async () => {
        const page = await service.findAllForActor(
          actor({ organizationId: ORG_B }),
        );

        expect(page.items.map((item) => item.id)).toEqual([PASSAGE_B]);
      });

      it('un actor sin condominio no ve ningún paso', async () => {
        const page = await service.findAllForActor(
          actor({ organizationId: null }),
        );

        expect(page).toEqual({ items: [], total: 0 });
      });

      it('el super-admin ve los de todos los condominios', async () => {
        const page = await service.findAllForActor(SUPER_ADMIN);

        expect(page.total).toBe(4);
        expect(passages.findAndCount.mock.calls[0][0]).toMatchObject({
          where: {},
        });
      });
    });
  });

  describe('findSnapshotForActor (GET /pedestrian-passages/:id/snapshot)', () => {
    const IMAGE = { stream: null, contentType: 'image/jpeg', contentLength: 3 };

    it('resuelve la imagen con la clave y la columna legacy del paso', async () => {
      resolveImage.mockResolvedValue(IMAGE);

      await expect(
        service.findSnapshotForActor(PASSAGE_1, actor()),
      ).resolves.toBe(IMAGE);
      expect(resolveImage).toHaveBeenCalledWith({
        key: STORED_KEY,
        legacyBase64: null,
      });
      passages.rows.push(legacyRow);
      await service.findSnapshotForActor(PASSAGE_LEGACY, actor());
      expect(resolveImage).toHaveBeenLastCalledWith({
        key: null,
        legacyBase64: SNAPSHOT,
      });
    });

    it('ajeno, inexistente o de un residente: null sin leer la imagen', async () => {
      await expect(
        service.findSnapshotForActor(PASSAGE_B, actor()),
      ).resolves.toBeNull();
      await expect(
        service.findSnapshotForActor(MISSING, actor()),
      ).resolves.toBeNull();
      await expect(
        service.findSnapshotForActor(PASSAGE_1, RESIDENT),
      ).resolves.toBeNull();
      expect(resolveImage).not.toHaveBeenCalled();
    });

    it('el super-admin lee la de cualquier condominio', async () => {
      resolveImage.mockResolvedValue(IMAGE);
      await expect(
        service.findSnapshotForActor(PASSAGE_B, SUPER_ADMIN),
      ).resolves.toBe(IMAGE);
    });
  });

  describe('rostro del Guardián (nivel bestshot)', () => {
    const FACE_JPEG = '/9j/BBBB';
    const PASSAGE_FACE = 'dddddddd-0000-4000-8000-0000000000fa';
    const FACE_KEY = `org/${ORG_A}/pedestrian-passages/2026/12/04/ffffffff-0000-4000-8000-00000000000f-face.jpg`;
    const FACE_KEY_RE = new RegExp(
      `^org/${ORG_A}/pedestrian-passages/2026/12/04/[0-9a-f-]{36}-face[.]jpg$`,
    );
    const IMAGE = { stream: null, contentType: 'image/jpeg', contentLength: 3 };

    function withFace(): void {
      passages.rows.push(
        passage({
          id: PASSAGE_FACE,
          faceKey: FACE_KEY,
          faceQuality: 0.62,
        }),
      );
    }

    it('ingesta: guarda faceKey (clave propia -face) y faceQuality y sube el recorte a R2', async () => {
      await service.createPassage(
        dto({
          snapshot_jpeg_b64: SNAPSHOT,
          face_jpeg_b64: FACE_JPEG,
          face_quality: 0.62,
        }),
        ORG_A,
      );
      await flush();

      const created = passages.create.mock.calls[0][0] as {
        snapshotKey: string;
        faceKey: string;
        faceQuality: number;
      };
      expect(created.faceKey).toMatch(FACE_KEY_RE);
      expect(created.faceKey).not.toBe(created.snapshotKey);
      expect(created.faceQuality).toBe(0.62);
      expect(created).not.toHaveProperty('face_jpeg_b64');
      const uploads = storeImage.mock.calls as Array<[string, Buffer]>;
      const faceUpload = uploads.find(([key]) => key === created.faceKey);
      expect(faceUpload?.[1]).toEqual(Buffer.from(FACE_JPEG, 'base64'));
      expect(uploads).toHaveLength(2);
    });

    it('cámara con el rostro apagado (off): descarta rostro y calidad en silencio y el paso se registra igual', async () => {
      const debug = jest.spyOn(Logger.prototype, 'debug');
      await expect(
        service.createPassage(
          dto({
            cameraId: CAM_A2,
            face_jpeg_b64: FACE_JPEG,
            face_quality: 0.9,
          }),
          ORG_A,
        ),
      ).resolves.toEqual({ id: expect.any(String) });
      await flush();

      expect(passages.create.mock.calls[0][0]).toMatchObject({
        cameraId: CAM_A2,
        faceKey: null,
        faceQuality: null,
      });
      expect(storeImage).not.toHaveBeenCalled();
      expect(JSON.stringify(debug.mock.calls)).not.toContain(FACE_JPEG);
      expect(JSON.stringify(debug.mock.calls)).not.toContain('-face');
    });

    it('cámara con el rostro apagado: un rostro inválido tampoco da 400 (no se procesa)', async () => {
      await expect(
        service.createPassage(
          dto({ cameraId: CAM_A2, face_jpeg_b64: 'AAAA' }),
          ORG_A,
        ),
      ).resolves.toEqual({ id: expect.any(String) });
    });

    it('cámara sin nivel de rostro (fila anterior a la columna): cuenta como off', async () => {
      cameras.rows.push({
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        name: 'Vieja',
        mountPath: 'vieja',
        organizationId: ORG_A,
      });
      await service.createPassage(
        dto({
          cameraId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          face_jpeg_b64: FACE_JPEG,
        }),
        ORG_A,
      );

      expect(passages.create.mock.calls[0][0]).toMatchObject({ faceKey: null });
      expect(storeImage).not.toHaveBeenCalled();
    });

    it('sin rostro: faceKey y faceQuality quedan en null (un face_quality suelto se descarta)', async () => {
      await service.createPassage(dto({ face_quality: 0.9 }), ORG_A);

      expect(passages.create.mock.calls[0][0]).toMatchObject({
        faceKey: null,
        faceQuality: null,
      });
      expect(storeImage).not.toHaveBeenCalled();
    });

    it('un rostro que no es JPEG válido o supera su tope propio: 400 y no se guarda nada', async () => {
      await expect(
        service.createPassage(dto({ face_jpeg_b64: 'AAAA' }), ORG_A),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.createPassage(
          dto({ face_jpeg_b64: `/9j/${'A'.repeat(200_000)}` }),
          ORG_A,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(passages.save).not.toHaveBeenCalled();
    });

    it('si ni R2 ni la cola reciben el rostro, la fila suelta faceKey y faceQuality', async () => {
      storeImage.mockResolvedValue('dropped');

      await service.createPassage(
        dto({ face_jpeg_b64: FACE_JPEG, face_quality: 0.5 }),
        ORG_A,
      );
      await flush();

      expect(passages.update).toHaveBeenCalledWith(
        { faceKey: expect.stringMatching(FACE_KEY_RE) },
        { faceKey: null, faceQuality: null },
      );
    });

    it('listado y detalle: hasFace + faceQuality, sin la clave ni la imagen', async () => {
      withFace();

      const page = await service.findAllForActor(actor());
      const item = page.items.find((entry) => entry.id === PASSAGE_FACE);
      expect(item).toMatchObject({ hasFace: true, faceQuality: 0.62 });
      const detail = await service.findOneForActor(PASSAGE_FACE, actor());
      expect(detail).toMatchObject({ hasFace: true, faceQuality: 0.62 });
      expect(JSON.stringify([page, detail])).not.toContain('face.jpg');
      expect(JSON.stringify([page, detail])).not.toContain('faceKey');
    });

    it('faceQuality sin faceKey (clave soltada) se informa como null', async () => {
      passages.rows.push(
        passage({ id: PASSAGE_FACE, faceKey: null, faceQuality: 0.4 }),
      );

      const detail = await service.findOneForActor(PASSAGE_FACE, actor());

      expect(detail).toMatchObject({ hasFace: false, faceQuality: null });
    });

    it('findFaceForActor: resuelve la imagen con la clave del rostro', async () => {
      withFace();
      resolveImage.mockResolvedValue(IMAGE);

      await expect(
        service.findFaceForActor(PASSAGE_FACE, actor()),
      ).resolves.toBe(IMAGE);
      expect(resolveImage).toHaveBeenCalledWith({
        key: FACE_KEY,
        legacyBase64: null,
      });
    });

    it('findFaceForActor: sin rostro, ajeno, inexistente o de un residente -> null sin leer R2', async () => {
      withFace();
      passages.rows.push(
        passage({
          id: 'dddddddd-0000-4000-8000-0000000000fb',
          cameraId: CAM_B,
          organizationId: ORG_B,
          faceKey: FACE_KEY,
        }),
      );

      await expect(
        service.findFaceForActor(PASSAGE_1, actor()),
      ).resolves.toBeNull();
      await expect(
        service.findFaceForActor(
          'dddddddd-0000-4000-8000-0000000000fb',
          actor(),
        ),
      ).resolves.toBeNull();
      await expect(
        service.findFaceForActor(MISSING, actor()),
      ).resolves.toBeNull();
      await expect(
        service.findFaceForActor(PASSAGE_FACE, RESIDENT),
      ).resolves.toBeNull();
      expect(resolveImage).not.toHaveBeenCalled();
    });

    it('findFaceForActor: el super-admin lee el de cualquier condominio', async () => {
      withFace();
      resolveImage.mockResolvedValue(IMAGE);

      await expect(
        service.findFaceForActor(PASSAGE_FACE, SUPER_ADMIN),
      ).resolves.toBe(IMAGE);
    });
  });

  describe('findOneForActor (GET /pedestrian-passages/:id)', () => {
    it('devuelve el item MÁS hasSnapshot (sin la imagen ni la clave)', async () => {
      const detail = await service.findOneForActor(PASSAGE_1, actor());

      expect(detail).toEqual({
        id: PASSAGE_1,
        cameraId: CAM_A,
        cameraName: 'Acceso HD',
        direction: 'entry',
        crossedAt: '2026-12-04T10:00:00.000Z',
        hasSnapshot: true,
        hasFace: false,
        faceQuality: null,
      });
      expect(passages.findOne).toHaveBeenCalledWith({
        where: { id: PASSAGE_1, organizationId: ORG_A },
      });
    });

    it('hasSnapshot es false si la foto ya venció por retención', async () => {
      const detail = await service.findOneForActor(PASSAGE_3, actor());

      expect(detail.hasSnapshot).toBe(false);
    });

    it('hasSnapshot es true con la columna legacy (transición)', async () => {
      passages.rows.push(legacyRow);
      const detail = await service.findOneForActor(PASSAGE_LEGACY, actor());

      expect(detail.hasSnapshot).toBe(true);
      expect(JSON.stringify(detail)).not.toContain('/9j/');
    });

    it('no expone organizationId, trackId ni confidence (solo el contrato)', async () => {
      const detail = await service.findOneForActor(PASSAGE_1, actor());

      expect(Object.keys(detail).sort()).toEqual([
        'cameraId',
        'cameraName',
        'crossedAt',
        'direction',
        'faceQuality',
        'hasFace',
        'hasSnapshot',
        'id',
      ]);
    });

    it('de OTRO condominio o inexistente -> 404 (igual)', async () => {
      await expect(service.findOneForActor(PASSAGE_B, actor())).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.findOneForActor(MISSING, actor())).rejects.toThrow(
        NotFoundException,
      );
    });

    it('un residente: 404 sin consultar', async () => {
      await expect(
        service.findOneForActor(PASSAGE_1, RESIDENT),
      ).rejects.toThrow(NotFoundException);
      expect(passages.findOne).not.toHaveBeenCalled();
    });

    it('el super-admin ve el de cualquier condominio', async () => {
      const detail = await service.findOneForActor(PASSAGE_B, SUPER_ADMIN);

      expect(detail.id).toBe(PASSAGE_B);
    });
  });

  describe('statsForActor (GET /pedestrian-passages/stats)', () => {
    const RANGE = {
      from: '2026-12-04T00:00:00.000Z',
      to: '2026-12-04T23:59:59.999Z',
    };

    it('cuenta entradas y salidas del condominio en el rango', async () => {
      await expect(service.statsForActor(actor(), RANGE)).resolves.toEqual({
        entries: 2,
        exits: 1,
      });
    });

    it('el rango recorta (solo la mañana)', async () => {
      await expect(
        service.statsForActor(actor(), {
          from: RANGE.from,
          to: '2026-12-04T11:00:00.000Z',
        }),
      ).resolves.toEqual({ entries: 1, exits: 0 });
    });

    it('cameraId acota a esa cámara', async () => {
      await expect(
        service.statsForActor(actor(), { ...RANGE, cameraId: CAM_A2 }),
      ).resolves.toEqual({ entries: 0, exits: 1 });
    });

    it('acotado al condominio: B cuenta lo suyo, no lo de A', async () => {
      await expect(
        service.statsForActor(actor({ organizationId: ORG_B }), RANGE),
      ).resolves.toEqual({ entries: 0, exits: 1 });
    });

    it('un residente: ceros sin consultar', async () => {
      await expect(service.statsForActor(RESIDENT, RANGE)).resolves.toEqual({
        entries: 0,
        exits: 0,
      });
      expect(passages.count).not.toHaveBeenCalled();
    });

    it('un actor sin condominio: ceros', async () => {
      await expect(
        service.statsForActor(actor({ organizationId: null }), RANGE),
      ).resolves.toEqual({ entries: 0, exits: 0 });
    });

    it('from posterior a to -> 400', async () => {
      await expect(
        service.statsForActor(actor(), { from: RANGE.to, to: RANGE.from }),
      ).rejects.toThrow(BadRequestException);
    });

    it('responde solo { entries, exits }', async () => {
      const stats = await service.statsForActor(actor(), RANGE);

      expect(Object.keys(stats).sort()).toEqual(['entries', 'exits']);
    });
  });

  describe('recortes de auditoría (face_shots)', () => {
    const SHOT_KEY_RE = new RegExp(
      `^org/${ORG_A}/pedestrian-passages/2026/12/04/[0-9a-f-]{36}-shot[.]jpg$`,
    );
    const shotDto = (quality = 0.7) => ({
      jpeg_b64: headerJpeg().toString('base64'),
      quality,
      det_score: 0.9,
      norm: 21,
      dt: -0.3,
    });
    const U1 = '7C9E6679-7425-40DE-944B-E07FC1F90AE7';
    // Los recortes solo se guardan si el paso trae identidad y se guarda
    // (cámara en shadow): `shadowDto` es ese paso.
    const identityBody = {
      votes: 0,
      frames: 2,
      reason: 'low_score' as const,
      model: 'm',
      galleryVersion: 'v',
      threshold: 0.4,
      minMargin: 0.05,
    };
    const shadowDto = (extra: Record<string, unknown> = {}) =>
      dto({ cameraId: CAM_SHADOW, identity: identityBody, ...extra });

    it('con la cámara en shadow y una identidad guarda una fila por recorte (posición, metadatos, clave -shot) y los sube a R2 sin esperar', async () => {
      await service.createPassage(
        shadowDto({ face_shots: [shotDto(0.7), shotDto(0.4)] }),
        ORG_A,
      );
      await flush();

      expect(shotsRepo.insert).toHaveBeenCalledTimes(1);
      const rows = shotsRepo.insert.mock.calls[0][0] as Array<
        Record<string, unknown>
      >;
      expect(rows.map((r) => r.position)).toEqual([0, 1]);
      expect(rows[0]).toMatchObject({
        organizationId: ORG_A,
        quality: 0.7,
        detScore: 0.9,
        norm: 21,
        dt: -0.3,
      });
      for (const row of rows) expect(row.key).toMatch(SHOT_KEY_RE);
      const uploads = (storeImage.mock.calls as Array<[string, Buffer]>).map(
        ([key]) => key,
      );
      expect(uploads).toEqual(
        expect.arrayContaining(rows.map((r) => r.key as string)),
      );
      // La fila del paso nunca lleva las imágenes.
      expect(JSON.stringify(passages.create.mock.calls[0][0])).not.toContain(
        'jpeg_b64',
      );
    });

    it('con el rostro apagado se descartan en silencio (ni se validan ni se guardan)', async () => {
      await service.createPassage(
        dto({
          cameraId: CAM_A2,
          face_shots: [{ ...shotDto(), jpeg_b64: 'basura' }],
        }),
        ORG_A,
      );

      expect(shotsRepo.insert).not.toHaveBeenCalled();
    });

    it('minimización: sin identidad (bestshot, o shadow sin identity) los recortes se descartan en silencio y el paso se guarda', async () => {
      const bestshot = await service.createPassage(
        dto({ face_shots: [shotDto()] }),
        ORG_A,
      );
      const noIdentity = await service.createPassage(
        dto({ cameraId: CAM_SHADOW, face_shots: [shotDto()] }),
        ORG_A,
      );
      await flush();

      expect(bestshot.id).toBeDefined();
      expect(noIdentity.id).toBeDefined();
      expect(shotsRepo.insert).not.toHaveBeenCalled();
      expect(storeImage).not.toHaveBeenCalled();
    });

    it('con la identidad apagada (función apagada) tampoco se guardan los recortes', async () => {
      faceFlag = 'false';

      await service.createPassage(
        shadowDto({ face_shots: [shotDto()] }),
        ORG_A,
      );

      expect(shotsRepo.insert).not.toHaveBeenCalled();
    });

    it('un recorte inválido se descarta con un aviso sin contenido y el paso se guarda igual con los demás', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const badB64 = headerJpeg(64, 64).toString('base64');

      const result = await service.createPassage(
        shadowDto({
          face_shots: [
            shotDto(0.7),
            { ...shotDto(), jpeg_b64: badB64 },
            shotDto(0.4),
          ],
        }),
        ORG_A,
      );
      await flush();

      expect(result.id).toBeDefined();
      expect(passages.save).toHaveBeenCalledTimes(1);
      const rows = shotsRepo.insert.mock.calls[0][0] as Array<
        Record<string, unknown>
      >;
      expect(rows.map((r) => [r.position, r.quality])).toEqual([
        [0, 0.7],
        [1, 0.4],
      ]);
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('face_shot_wrong_size_or_malformed_jpeg');
      expect(logged).not.toContain(badB64);
    });

    it('si TODOS los recortes son inválidos el paso se guarda sin recortes', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      const result = await service.createPassage(
        shadowDto({ face_shots: [{ ...shotDto(), jpeg_b64: 'basura' }] }),
        ORG_A,
      );

      expect(result.id).toBeDefined();
      expect(shotsRepo.insert).not.toHaveBeenCalled();
    });

    it('si registrar los recortes falla, el paso queda guardado igual', async () => {
      shotsRepo.insert.mockRejectedValue(new Error('db'));

      const result = await service.createPassage(
        shadowDto({ face_shots: [shotDto()] }),
        ORG_A,
      );

      expect(result.id).toBeDefined();
      await flush();
      expect(storeImage).not.toHaveBeenCalled();
    });

    it('si ni R2 ni la cola reciben un recorte, se borra su fila', async () => {
      storeImage.mockResolvedValue('dropped');

      await service.createPassage(
        shadowDto({ face_shots: [shotDto()] }),
        ORG_A,
      );
      await flush();

      const key = (
        shotsRepo.insert.mock.calls[0][0] as Array<{ key: string }>
      )[0].key;
      expect(shotsRepo.delete).toHaveBeenCalledWith({ key });
    });

    describe('identity.crops y aggregation', () => {
      const identity = (extra: Record<string, unknown> = {}) => ({
        userId: null,
        score: 0.2,
        margin: 0.1,
        votes: 0,
        frames: 2,
        reason: 'low_score' as const,
        model: 'm',
        galleryVersion: 'v',
        threshold: 0.4,
        minMargin: 0.05,
        ...extra,
      });

      beforeEach(() => {
        recorder.record.mockClear();
      });

      it('los pasa al guardado (ids en minúsculas) cuando la cámara es shadow', async () => {
        await service.createPassage(
          dto({
            cameraId: CAM_SHADOW,
            face_shots: [shotDto(), shotDto()],
            identity: identity({
              aggregation: 'topk',
              crops: [
                { top1_user_id: U1, top1: 0.2, top2: 0.1 },
                { top1_user_id: null },
              ],
            }),
          }),
          ORG_A,
        );

        const stored = recorder.record.mock.calls[0][3] as Record<
          string,
          unknown
        >;
        expect(stored.aggregation).toBe('topk');
        expect(stored.crops).toEqual([
          { top1UserId: U1.toLowerCase(), top1: 0.2, top2: 0.1 },
          { top1UserId: null, top1: null, top2: null },
        ]);
      });

      it('crops de largo distinto al de los recortes: se descartan y la identificación se guarda sin ellos', async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);

        const result = await service.createPassage(
          dto({
            cameraId: CAM_SHADOW,
            face_shots: [shotDto(), shotDto()],
            identity: identity({ aggregation: 'topk', crops: [{ top1: 0.1 }] }),
          }),
          ORG_A,
        );

        expect(result.id).toBeDefined();
        const stored = recorder.record.mock.calls[0][3] as Record<
          string,
          unknown
        >;
        expect(stored.crops).toBeNull();
        expect(stored.aggregation).toBe('topk');
      });

      it('un recorte inválido arrastra su crop: quedan alineados los conservados', async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);

        await service.createPassage(
          dto({
            cameraId: CAM_SHADOW,
            face_shots: [
              shotDto(),
              { ...shotDto(), jpeg_b64: 'basura' },
              shotDto(),
            ],
            identity: identity({
              crops: [{ top1: 0.1 }, { top1: 0.2 }, { top1: 0.3 }],
            }),
          }),
          ORG_A,
        );

        const stored = recorder.record.mock.calls[0][3] as {
          crops: Array<{ top1: number }>;
        };
        expect(stored.crops.map((c) => c.top1)).toEqual([0.1, 0.3]);
      });

      it('aggregation inválida se descarta y la identificación se guarda', async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);

        await service.createPassage(
          dto({
            cameraId: CAM_SHADOW,
            identity: identity({ aggregation: 'max' }),
          }),
          ORG_A,
        );

        expect(
          (recorder.record.mock.calls[0][3] as { aggregation: unknown })
            .aggregation,
        ).toBeNull();
      });

      it('sin recortes los crops se aceptan tal cual (no hay con qué alinear)', async () => {
        await service.createPassage(
          dto({
            cameraId: CAM_SHADOW,
            identity: identity({ crops: [{ top1: 0.1 }, { top1: 0.2 }] }),
          }),
          ORG_A,
        );

        expect(
          (recorder.record.mock.calls[0][3] as { crops: unknown[] }).crops,
        ).toHaveLength(2);
      });

      it('fuera de shadow la identidad (y sus crops) se descarta; el paso se guarda y los recortes también se descartan (sin identidad no se guardan)', async () => {
        await service.createPassage(
          dto({
            face_shots: [shotDto()],
            identity: identity({ crops: [{ top1: 0.1 }] }),
          }),
          ORG_A,
        );

        expect(recorder.record).not.toHaveBeenCalled();
        expect(shotsRepo.insert).not.toHaveBeenCalled();
      });
    });
  });
});
