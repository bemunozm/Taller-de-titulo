import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import { DetectionsService } from './detections.service';
import {
  asGateSafetyService,
  createGateSafetyDouble,
} from './gate-safety.double';
import type { CreatePlateDetectionDto } from './dto/create-plate-detection.dto';
import type { PlateDetection } from './entities/plate-detection.entity';
import type { AccessAttempt } from './entities/access-attempt.entity';
import type { Camera } from '../cameras/entities/camera.entity';
import type { VehiclesService } from '../vehicles/vehicles.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { UsersService } from '../users/users.service';
import type { HubGateway } from '../hub/hub.gateway';
import type { DoorOpenAuditor } from '../hub/door-open-auditor';
import type { VisitsService } from '../visits/visits.service';
import type { Notification } from '../notifications/entities/notification.entity';
import { MediaService } from '../storage/media.service';
import { MemoryStorageDriver } from '../storage/memory-storage.driver';
import { StorageService } from '../storage/storage.service';
import { MAX_IMAGE_B64_LENGTH } from '../storage/jpeg-image';
import {
  asPassagesService,
  createPassagesDouble,
} from '../test-utils/passages.double';

const ORG = '11111111-1111-4111-8111-111111111111';
const CAMERA_ID = '22222222-2222-4222-8222-222222222222';
const CROP = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const FRAME = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 5, 6, 7, 8, 9]);
const CROP_B64 = CROP.toString('base64');
const FRAME_B64 = FRAME.toString('base64');
const noConfig = { get: () => undefined } as unknown as ConfigService;

/** Cola de respaldo en memoria con la superficie que usa `MediaService`. */
function fakeOutbox(initialRows = 0) {
  const rows: Array<{ objectKey: string; contentType: string; body: Buffer }> =
    [];
  return {
    rows,
    insert: jest.fn((row: (typeof rows)[number]) => {
      rows.push(row);
      return Promise.resolve();
    }),
    findOne: jest.fn(({ where }: { where: { objectKey: string } }) =>
      Promise.resolve(
        rows.find((r) => r.objectKey === where.objectKey) ?? null,
      ),
    ),
    createQueryBuilder: jest.fn(() => {
      const qb = {
        select: () => qb,
        addSelect: () => qb,
        getRawOne: () =>
          Promise.resolve({
            rows: String(initialRows + rows.length),
            bytes: '0',
          }),
        // `deleteImages`: limpia la cola por clave.
        delete: () => qb,
        where: () => qb,
        execute: () => Promise.resolve({ affected: 0 }),
      };
      return qb;
    }),
  };
}

describe('DetectionsService — ingesta de imágenes a R2', () => {
  let storage: MemoryStorageDriver;
  let outbox: ReturnType<typeof fakeOutbox>;
  let saved: PlateDetection[];
  let service: DetectionsService;
  let notifications: { notifyByRoleForOrganization: jest.Mock };
  let vehicles: { findByPlate: jest.Mock };
  let detectionsRepoDouble: { save: jest.Mock; update: jest.Mock };

  function build(initialQueueRows = 0): void {
    storage = new MemoryStorageDriver();
    outbox = fakeOutbox(initialQueueRows);
    const media = new MediaService(
      new StorageService(storage),
      outbox as unknown as ConstructorParameters<typeof MediaService>[1],
    );
    saved = [];
    const detectionsRepo = {
      create: jest.fn((dto: object) => ({ ...dto }) as PlateDetection),
      save: jest.fn((entity: PlateDetection) => {
        const row = { ...entity, id: 'detection-1', createdAt: new Date() };
        saved.push(row);
        return Promise.resolve(row);
      }),
      // `settleImages`: vacía la clave si ni la cola aceptó la imagen.
      update: jest.fn(
        (criteria: Partial<PlateDetection>, patch: Partial<PlateDetection>) => {
          for (const row of saved) {
            if (
              row.id === criteria.id &&
              (criteria.plateCropKey === undefined ||
                row.plateCropKey === criteria.plateCropKey) &&
              (criteria.fullFrameKey === undefined ||
                row.fullFrameKey === criteria.fullFrameKey)
            ) {
              Object.assign(row, patch);
            }
          }
          return Promise.resolve({ affected: 1 });
        },
      ),
    };
    detectionsRepoDouble = detectionsRepo;
    const attemptsRepo = {
      create: jest.fn((dto: object) => ({ ...dto }) as AccessAttempt),
      save: jest.fn((entity: object) =>
        Promise.resolve({ id: 'attempt-1', ...entity } as AccessAttempt),
      ),
    };
    notifications = {
      notifyByRoleForOrganization: jest
        .fn()
        .mockResolvedValue([{ id: 'notif-1' } as Notification]),
    };
    vehicles = { findByPlate: jest.fn().mockResolvedValue(null) };
    service = new DetectionsService(
      detectionsRepo as unknown as Repository<PlateDetection>,
      attemptsRepo as unknown as Repository<AccessAttempt>,
      {
        findOne: jest.fn().mockResolvedValue({
          id: CAMERA_ID,
          organizationId: ORG,
          active: true,
          enableLpr: true,
          lprSettings: { action: 'access' },
        }),
      } as unknown as Repository<Camera>,
      vehicles as unknown as VehiclesService,
      notifications as unknown as NotificationsService,
      {
        isActiveMemberOfOrganization: jest.fn().mockResolvedValue(true),
      } as unknown as UsersService,
      { sendDoorOpen: jest.fn().mockReturnValue(1) } as unknown as HubGateway,
      { record: jest.fn() } as unknown as DoorOpenAuditor,
      {
        validateAccess: jest
          .fn()
          .mockResolvedValue({ valid: false, message: 'no' }),
      } as unknown as VisitsService,
      media,
      noConfig,
      asPassagesService(
        createPassagesDouble({
          saveDetection: (d) => detectionsRepo.save(d),
          saveAttempt: (a) => attemptsRepo.save(a),
        }),
      ),
      asGateSafetyService(createGateSafetyDouble()),
    );
  }

  const dto = (
    overrides: Partial<CreatePlateDetectionDto> = {},
  ): CreatePlateDetectionDto => ({
    cameraId: CAMERA_ID,
    plate: 'ABCD12',
    meta: { direction: 'entry' },
    ...overrides,
  });

  beforeEach(() => build());

  it('sube recorte y cuadro a R2, guarda las claves y NO persiste base64 en meta', async () => {
    await service.createDetection(
      dto({
        meta: {
          direction: 'entry',
          snapshot_jpeg_b64: CROP_B64,
          full_frame_jpeg_b64: FRAME_B64,
        },
      }),
      ORG,
    );

    expect(storage.objects.size).toBe(2);
    const [row] = saved;
    expect(row.plateCropKey).toMatch(
      new RegExp(
        `^org/${ORG}/plates/\\d{4}/\\d{2}/\\d{2}/[0-9a-f-]{36}-crop\\.jpg$`,
      ),
    );
    expect(row.fullFrameKey).toMatch(/-frame\.jpg$/);
    expect(storage.objects.get(row.plateCropKey as string)?.body).toEqual(CROP);
    expect(storage.objects.get(row.fullFrameKey as string)?.body).toEqual(
      FRAME,
    );
    expect(storage.objects.get(row.plateCropKey as string)?.contentType).toBe(
      'image/jpeg',
    );
    expect(row.meta).toMatchObject({ direction: 'entry' });
    expect(Object.keys(row.meta ?? {})).not.toEqual(
      expect.arrayContaining(['snapshot_jpeg_b64']),
    );
    expect(Object.keys(row.meta ?? {})).not.toEqual(
      expect.arrayContaining(['full_frame_jpeg_b64']),
    );
    expect(JSON.stringify(row)).not.toContain('/9j/');
  });

  it('las claves no llevan la patente ni datos personales', async () => {
    await service.createDetection(
      dto({ meta: { snapshot_jpeg_b64: CROP_B64 } }),
      ORG,
    );

    for (const key of storage.objects.keys()) {
      expect(key.toLowerCase()).not.toContain('abcd12');
    }
  });

  it('la respuesta al worker sale sin base64, rutas ni claves (y con flags)', async () => {
    const result = await service.createDetection(
      dto({
        meta: { snapshot_jpeg_b64: CROP_B64, full_frame_jpeg_b64: FRAME_B64 },
      }),
      ORG,
    );

    expect(result.detection).toMatchObject({ hasCrop: true, hasFrame: true });
    const json = JSON.stringify(result);
    expect(json).not.toContain('/9j/');
    expect(json).not.toContain('org/');
    for (const field of ['plateCropKey', 'fullFrameKey', 'full_frame_path']) {
      expect(json).not.toContain(field);
    }
  });

  it('worker anterior con full_frame_path: no falla, no se guarda ni se devuelve', async () => {
    const result = await service.createDetection(
      dto({ full_frame_path: '/data/lpr/detecciones/cam-frame.jpg' }),
      ORG,
    );

    expect(saved).toHaveLength(1);
    expect(saved[0].full_frame_path).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('cam-frame');
    expect(storage.objects.size).toBe(0);
  });

  it.each([
    [
      'prefijo data:',
      { snapshot_jpeg_b64: `data:image/jpeg;base64,${CROP_B64}` },
    ],
    ['no es base64', { full_frame_jpeg_b64: '!!!!' }],
    ['base64 que no es JPEG', { snapshot_jpeg_b64: 'AAAAAAAA' }],
    [
      'sobre el tope',
      { full_frame_jpeg_b64: '/9j/' + 'A'.repeat(MAX_IMAGE_B64_LENGTH) },
    ],
  ])('imagen inválida (%s): 400 y no se guarda nada', async (_n, meta) => {
    await expect(
      service.createDetection(dto({ meta }), ORG),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(saved).toHaveLength(0);
    expect(storage.objects.size).toBe(0);
  });

  it('R2 caído: la detección se guarda igual con sus claves y las imágenes quedan en la cola', async () => {
    storage.failing = true;

    const result = await service.createDetection(
      dto({
        meta: { snapshot_jpeg_b64: CROP_B64, full_frame_jpeg_b64: FRAME_B64 },
      }),
      ORG,
    );

    expect(saved).toHaveLength(1);
    expect(saved[0].plateCropKey).toBeTruthy();
    expect(saved[0].fullFrameKey).toBeTruthy();
    expect(outbox.rows.map((r) => r.objectKey).sort()).toEqual(
      [saved[0].plateCropKey, saved[0].fullFrameKey].sort(),
    );
    expect(result.detection).toMatchObject({ hasCrop: true, hasFrame: true });
  });

  it('cola llena: la detección se guarda SIN clave (vale más el registro que la foto)', async () => {
    build(2_000);
    storage.failing = true;

    await service.createDetection(
      dto({ meta: { snapshot_jpeg_b64: CROP_B64 } }),
      ORG,
    );

    expect(saved).toHaveLength(1);
    // La clave se asignó antes de persistir (la subida no se espera)...
    const [firstSaved] = detectionsRepoDouble.save.mock.calls[0] as [
      PlateDetection,
    ];
    expect(firstSaved.plateCropKey).toMatch(/-crop[.]jpg$/);
    // ...y al comprobar que ni R2 ni la cola recibieron la imagen, se vacía.
    await service.flushImageUploads();
    expect(saved[0].plateCropKey).toBeNull();
    expect(outbox.rows).toHaveLength(0);
  });

  describe('la subida a R2 NO retrasa la decisión de acceso', () => {
    it('con R2 colgado, createDetection responde igual, con las claves ya guardadas; la imagen llega después', async () => {
      build();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      jest
        .spyOn(storage, 'put')
        .mockImplementation(async (key, body, contentType) => {
          await gate;
          return MemoryStorageDriver.prototype.put.call(
            storage,
            key,
            body,
            contentType,
          ) as Promise<void>;
        });

      const result = await service.createDetection(
        dto({
          meta: {
            snapshot_jpeg_b64: CROP_B64,
            full_frame_jpeg_b64: FRAME_B64,
          },
        }),
        ORG,
      );

      // Respondió y decidió el acceso sin esperar a R2 (aún no hay objetos).
      expect(result.attempt).toBeTruthy();
      expect(storage.objects.size).toBe(0);
      expect(saved[0].plateCropKey).toMatch(/-crop[.]jpg$/);
      expect(saved[0].fullFrameKey).toMatch(/-frame.jpg$/);
      expect(result.detection).toMatchObject({ hasCrop: true, hasFrame: true });

      release();
      await service.flushImageUploads();
      expect(storage.objects.has(saved[0].plateCropKey as string)).toBe(true);
      expect(storage.objects.has(saved[0].fullFrameKey as string)).toBe(true);
    });

    it('lectura INMEDIATA tras la ingesta con R2 lento: recorte y cuadro se sirven (no 404) y luego salen de R2', async () => {
      build();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      jest
        .spyOn(storage, 'put')
        .mockImplementation(async (key, body, contentType) => {
          await gate;
          return MemoryStorageDriver.prototype.put.call(
            storage,
            key,
            body,
            contentType,
          ) as Promise<void>;
        });
      const media = (
        service as unknown as {
          media: { readImage: (key: string) => Promise<unknown> };
        }
      ).media;

      await service.createDetection(
        dto({
          meta: { snapshot_jpeg_b64: CROP_B64, full_frame_jpeg_b64: FRAME_B64 },
        }),
        ORG,
      );
      const row = saved[0];

      // R2 aún no tiene nada, pero la lectura inmediata encuentra ambas.
      expect(storage.objects.size).toBe(0);
      expect(await media.readImage(row.plateCropKey as string)).not.toBeNull();
      expect(await media.readImage(row.fullFrameKey as string)).not.toBeNull();

      release();
      await service.flushImageUploads();
      expect(storage.objects.size).toBe(2);
      expect(await media.readImage(row.fullFrameKey as string)).not.toBeNull();
    });

    it('si la ingesta falla tras lanzar la subida, no deja objetos huérfanos', async () => {
      build();
      detectionsRepoDouble.save.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.createDetection(
          dto({ meta: { snapshot_jpeg_b64: CROP_B64 } }),
          ORG,
        ),
      ).rejects.toThrow('db down');
      await service.flushImageUploads();

      expect(storage.objects.size).toBe(0);
    });
  });

  it('sin imágenes: no toca R2 y los flags quedan en false', async () => {
    const result = await service.createDetection(dto(), ORG);

    expect(storage.objects.size).toBe(0);
    expect(result.detection).toMatchObject({ hasCrop: false, hasFrame: false });
  });

  it('notificación de vehículo pendiente: detectionId y hasFrame, sin fullFramePath', async () => {
    await service.createDetection(
      dto({ meta: { full_frame_jpeg_b64: FRAME_B64 } }),
      ORG,
    );

    const call = notifications.notifyByRoleForOrganization.mock.calls[0] as [
      string,
      string,
      unknown,
      string,
      string,
      { data: Record<string, unknown> },
    ];
    const data = call[5].data;
    expect(data.detectionId).toBe('detection-1');
    expect(data.hasFrame).toBe(true);
    expect(JSON.stringify(data)).not.toContain('fullFramePath');
    expect(JSON.stringify(data)).not.toContain('org/');
  });
});
