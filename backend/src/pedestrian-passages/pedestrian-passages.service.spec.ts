import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import type { Repository } from 'typeorm';
import type { Camera } from '../cameras/entities/camera.entity';
import type { TenantActor } from '../common/tenant/tenant-actor';
import {
  createCamerasRepositoryDouble,
  createPassagesRepositoryDouble,
} from '../test-utils/pedestrian-passages.doubles';
import type { CreatePedestrianPassageDto } from './dto/create-pedestrian-passage.dto';
import type { PedestrianPassage } from './entities/pedestrian-passage.entity';
import { PedestrianPassagesModule } from './pedestrian-passages.module';
import { PedestrianPassagesService } from './pedestrian-passages.service';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_A2 = 'a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PASSAGE_1 = 'dddddddd-0000-4000-8000-000000000001';
const PASSAGE_2 = 'dddddddd-0000-4000-8000-000000000002';
const PASSAGE_3 = 'dddddddd-0000-4000-8000-000000000003';
const PASSAGE_B = 'dddddddd-0000-4000-8000-00000000000b';
const MISSING = 'dddddddd-0000-4000-8000-0000000000ff';
const SNAPSHOT = '/9j/AAAA';

function passage(overrides: Partial<PedestrianPassage>): PedestrianPassage {
  return {
    id: PASSAGE_1,
    organizationId: ORG_A,
    cameraId: CAM_A,
    direction: 'entry',
    crossedAt: new Date('2026-12-04T10:00:00.000Z'),
    trackId: 1,
    confidence: 0.9,
    snapshotJpegB64: SNAPSHOT,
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
    encryptedSourceUrl: 'cifrado-que-no-debe-salir',
  },
  { id: CAM_A2, name: 'Patio', mountPath: 'patio', organizationId: ORG_A },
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

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    passages = createPassagesRepositoryDouble(ROWS);
    cameras = createCamerasRepositoryDouble(CAMERAS);
    service = new PedestrianPassagesService(
      passages as unknown as Repository<PedestrianPassage>,
      cameras as unknown as Repository<Camera>,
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
        snapshotJpegB64: SNAPSHOT,
      });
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
          snapshotJpegB64: null,
        });
      }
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
          select: { id: true, organizationId: true },
        });
        await service.createPassage(dto({ cameraId: CAM_A }), ORG_A);
        expect(cameras.findOne).toHaveBeenLastCalledWith({
          where: [
            { id: CAM_A, organizationId: ORG_A },
            { mountPath: CAM_A, organizationId: ORG_A },
          ],
          select: { id: true, organizationId: true },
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
    it('el servicio solo depende de los dos repositorios (ni visión/IA ni gateway)', () => {
      const params = Reflect.getMetadata(
        'design:paramtypes',
        PedestrianPassagesService,
      ) as Array<{ name: string }>;

      expect(params.map((param) => param.name)).toEqual([
        'Repository',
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
      });
      expect(page.items[1].cameraName).toBe('Patio');
      for (const item of page.items) {
        expect(Object.keys(item).sort()).toEqual([
          'cameraId',
          'cameraName',
          'crossedAt',
          'direction',
          'id',
        ]);
      }
      expect(JSON.stringify(page)).not.toContain(SNAPSHOT);
      // El SELECT tampoco la trae de la BD (cada fila pesa decenas de KB).
      const { select } = passages.findAndCount.mock.calls[0][0] as {
        select: Record<string, boolean>;
      };
      expect(select).not.toHaveProperty('snapshotJpegB64');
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

  describe('findOneForActor (GET /pedestrian-passages/:id)', () => {
    it('devuelve el item MÁS la foto (snapshotJpegB64)', async () => {
      const detail = await service.findOneForActor(PASSAGE_1, actor());

      expect(detail).toEqual({
        id: PASSAGE_1,
        cameraId: CAM_A,
        cameraName: 'Acceso HD',
        direction: 'entry',
        crossedAt: '2026-12-04T10:00:00.000Z',
        snapshotJpegB64: SNAPSHOT,
      });
      expect(passages.findOne).toHaveBeenCalledWith({
        where: { id: PASSAGE_1, organizationId: ORG_A },
      });
    });

    it('snapshotJpegB64 es null si la foto ya venció por retención', async () => {
      const detail = await service.findOneForActor(PASSAGE_3, actor());

      expect(detail.snapshotJpegB64).toBeNull();
    });

    it('no expone organizationId, trackId ni confidence (solo el contrato)', async () => {
      const detail = await service.findOneForActor(PASSAGE_1, actor());

      expect(Object.keys(detail).sort()).toEqual([
        'cameraId',
        'cameraName',
        'crossedAt',
        'direction',
        'id',
        'snapshotJpegB64',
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
});
