import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import { DetectionsService } from './detections.service';
import { DetectionsController } from './detections.controller';
import { asMediaService, createMediaDouble } from './media.double';
import {
  asGateSafetyService,
  createGateSafetyDouble,
} from './gate-safety.double';
import { ATTEMPT_DECISIONS } from './access-decision';
import type { AccessAttempt } from './entities/access-attempt.entity';
import type { PlateDetection } from './entities/plate-detection.entity';
import type { VehiclePassagesService } from './vehicle-passages.service';
import type { Camera } from '../cameras/entities/camera.entity';
import type { VehiclesService } from '../vehicles/vehicles.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { UsersService } from '../users/users.service';
import type { HubGateway } from '../hub/hub.gateway';
import type { DoorOpenAuditor } from '../hub/door-open-auditor';
import type { VisitsService } from '../visits/visits.service';
import type { AuditSearchRecorder } from '../audit/audit-search-recorder';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import type { FamilyScope, TenantActor } from '../common/tenant/tenant-actor';
import { handlerMetadata } from '../test-utils/handler-metadata';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import { AUDITABLE_KEY } from '../audit/decorators/auditable.decorator';

/** Request mínima de `listAttempts` (la auditoría de búsquedas lee ip y user-agent). */
const REQUEST = { headers: {} };

const ORG_A = '11111111-1111-4111-8111-111111111111';
const CTX_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };
const SUPER_ADMIN: TenantContext = { organizationId: null, isSuperAdmin: true };
const RESIDENT: FamilyScope = { userId: 'res-1', familyId: 'fam-1' };
const CAM_ID = 'cccccccc-0000-4000-8000-00000000000c';
const CAM_OTHER = 'dddddddd-0000-4000-8000-00000000000d';
const ATTEMPT_ID = 'aaaaaaaa-0000-4000-8000-00000000000a';
const FROM = '2026-12-04T00:00:00.000Z';
const TO = '2026-12-04T23:59:59.999Z';

interface RecordingQb {
  andWhereCalls: Array<[string, Record<string, unknown>?]>;
  whereCalls: Array<[string, Record<string, unknown>?]>;
  calls: Record<string, unknown[][]>;
  rows: unknown[];
  total: number;
  one: unknown;
  raw: unknown;
  [method: string]: unknown;
}

function recordingQb(): RecordingQb {
  const qb: RecordingQb = {
    andWhereCalls: [],
    whereCalls: [],
    calls: {},
    rows: [],
    total: 0,
    one: null,
    raw: undefined,
  };
  for (const method of [
    'leftJoin',
    'leftJoinAndSelect',
    'orderBy',
    'addOrderBy',
    'take',
    'skip',
    'select',
    'addSelect',
    'setParameters',
  ]) {
    qb[method] = jest.fn((...args: unknown[]) => {
      (qb.calls[method] ??= []).push(args);
      return qb;
    });
  }
  qb.where = jest.fn((sql: string, params?: Record<string, unknown>) => {
    qb.whereCalls.push([sql, params]);
    return qb;
  });
  qb.andWhere = jest.fn((sql: string, params?: Record<string, unknown>) => {
    qb.andWhereCalls.push([sql, params]);
    return qb;
  });
  qb.getManyAndCount = jest.fn(() => Promise.resolve([qb.rows, qb.total]));
  qb.getOne = jest.fn(() => Promise.resolve(qb.one));
  qb.getRawOne = jest.fn(() => Promise.resolve(qb.raw));
  return qb;
}

function attempt(overrides: Record<string, unknown> = {}): AccessAttempt {
  return {
    id: ATTEMPT_ID,
    decision: 'Permitido',
    organizationId: ORG_A,
    passageId: 'p-1',
    residente: null,
    detection: { id: 'det-1', plate: 'ABCD12', cameraId: CAM_ID },
    ...overrides,
  } as unknown as AccessAttempt;
}

describe('DetectionsService — trazabilidad de intentos (listado, detalle, totales)', () => {
  let qbs: RecordingQb[];
  let attemptsRepo: { createQueryBuilder: jest.Mock };
  let cameraRepo: { find: jest.Mock; findOne: jest.Mock };
  let usersService: { findByFamily: jest.Mock };
  let vehiclesService: { findByOwnerIds: jest.Mock };
  let attachPassages: jest.Mock;
  let service: DetectionsService;

  function lastQb(): RecordingQb {
    return qbs[qbs.length - 1];
  }

  function withQb(setup: (qb: RecordingQb) => void): void {
    attemptsRepo.createQueryBuilder.mockImplementationOnce(() => {
      const qb = recordingQb();
      setup(qb);
      qbs.push(qb);
      return qb;
    });
  }

  beforeEach(() => {
    qbs = [];
    attemptsRepo = {
      createQueryBuilder: jest.fn(() => {
        const qb = recordingQb();
        qbs.push(qb);
        return qb;
      }),
    };
    cameraRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
    };
    usersService = { findByFamily: jest.fn() };
    vehiclesService = { findByOwnerIds: jest.fn() };
    attachPassages = jest.fn((rows: AccessAttempt[]) =>
      Promise.resolve(
        rows.map((row) => ({
          ...row,
          passage: row.passageId
            ? {
                id: row.passageId,
                sightings: [
                  { detectionId: 'det-1', cameraId: CAM_ID },
                  { detectionId: 'det-2', cameraId: CAM_OTHER },
                ],
              }
            : null,
        })),
      ),
    );
    service = new DetectionsService(
      {} as Repository<PlateDetection>,
      attemptsRepo as unknown as Repository<AccessAttempt>,
      cameraRepo as unknown as Repository<Camera>,
      vehiclesService as unknown as VehiclesService,
      {} as NotificationsService,
      usersService as unknown as UsersService,
      {} as HubGateway,
      { record: jest.fn() } as unknown as DoorOpenAuditor,
      {} as VisitsService,
      asMediaService(createMediaDouble()),
      { get: () => undefined } as unknown as ConfigService,
      { attachPassages } as unknown as VehiclePassagesService,
      asGateSafetyService(createGateSafetyDouble()),
    );
  });

  describe('findAttemptsPage', () => {
    it('devuelve { items, total } con el total del filtro, no el de la página', async () => {
      withQb((qb) => {
        qb.rows = [attempt()];
        qb.total = 137;
      });

      const page = await service.findAttemptsPage({}, CTX_A);

      expect(page.total).toBe(137);
      expect(page.items).toHaveLength(1);
    });

    it('por defecto 50 por página desde el offset 0, de la más nueva a la más antigua', async () => {
      await service.findAttemptsPage({}, CTX_A);

      const qb = lastQb();
      expect(qb.calls.take).toEqual([[50]]);
      expect(qb.calls.skip).toEqual([[0]]);
      expect(qb.calls.orderBy).toEqual([['attempt.createdAt', 'DESC']]);
      expect(qb.calls.addOrderBy).toEqual([['attempt.id', 'DESC']]);
    });

    it('limit y offset se respetan y el límite se acota a 100', async () => {
      await service.findAttemptsPage({ limit: 20, offset: 40 }, CTX_A);
      await service.findAttemptsPage({ limit: 5000 }, CTX_A);

      expect(qbs[0].calls.take).toEqual([[20]]);
      expect(qbs[0].calls.skip).toEqual([[40]]);
      expect(qbs[1].calls.take).toEqual([[100]]);
    });

    it('filtra por el condominio del actor; el super-admin no tiene filtro de condominio', async () => {
      await service.findAttemptsPage({}, CTX_A);
      await service.findAttemptsPage({}, SUPER_ADMIN);

      expect(qbs[0].andWhereCalls).toContainEqual([
        'attempt."organizationId" = :tenantOrgId',
        { tenantOrgId: ORG_A },
      ]);
      expect(qbs[1].andWhereCalls).toEqual([]);
    });

    it('sin condominio -> 1 = 0 (nada)', async () => {
      await service.findAttemptsPage(
        {},
        { organizationId: null, isSuperAdmin: false },
      );

      expect(lastQb().andWhereCalls).toEqual([['1 = 0', undefined]]);
    });

    describe('alcance por familia (sin condominium.view-all)', () => {
      it('solo las patentes de su familia, desde que se registró el vehículo', async () => {
        const since = new Date('2026-10-01T10:00:00Z');
        usersService.findByFamily.mockResolvedValue([{ id: 'res-1' }]);
        vehiclesService.findByOwnerIds.mockResolvedValue([
          { plate: 'abcd12', scopeSince: since },
        ]);

        await service.findAttemptsPage(
          { decision: 'Denegado' },
          CTX_A,
          RESIDENT,
        );

        expect(lastQb().andWhereCalls).toContainEqual([
          '((UPPER(detection.plate) = :familyPlate0 AND detection.createdAt >= :familyPlateSince0))',
          { familyPlate0: 'ABCD12', familyPlateSince0: since },
        ]);
        // Los filtros se SUMAN al alcance, no lo reemplazan.
        expect(lastQb().andWhereCalls).toContainEqual([
          'attempt.decision = :decisionFilter',
          { decisionFilter: 'Denegado' },
        ]);
      });

      it('sin familia o sin vehículos -> página vacía sin consultar', async () => {
        await expect(
          service.findAttemptsPage({}, CTX_A, {
            userId: 'res-solo',
            familyId: null,
          }),
        ).resolves.toEqual({ items: [], total: 0 });
        expect(lastQb().getManyAndCount).not.toHaveBeenCalled();

        usersService.findByFamily.mockResolvedValue([{ id: 'res-1' }]);
        vehiclesService.findByOwnerIds.mockResolvedValue([]);
        await expect(
          service.findAttemptsPage({}, CTX_A, RESIDENT),
        ).resolves.toEqual({ items: [], total: 0 });
      });
    });

    describe('filtros', () => {
      it.each(ATTEMPT_DECISIONS)('decision %s', async (decision) => {
        await service.findAttemptsPage({ decision }, CTX_A);

        expect(lastQb().andWhereCalls).toContainEqual([
          'attempt.decision = :decisionFilter',
          { decisionFilter: decision },
        ]);
      });

      it('from y to -> rango inclusivo sobre la fecha del intento', async () => {
        await service.findAttemptsPage({ from: FROM, to: TO }, CTX_A);

        expect(lastQb().andWhereCalls).toEqual(
          expect.arrayContaining([
            ['attempt.createdAt >= :rangeFrom', { rangeFrom: new Date(FROM) }],
            ['attempt.createdAt <= :rangeTo', { rangeTo: new Date(TO) }],
          ]),
        );
      });

      it('from posterior a to -> 400 sin consultar', async () => {
        await expect(
          service.findAttemptsPage({ from: TO, to: FROM }, CTX_A),
        ).rejects.toThrow(BadRequestException);
        expect(lastQb().getManyAndCount).not.toHaveBeenCalled();
      });

      it('cameraId (UUID) coincide con el id y con el mountPath de la cámara (con y sin _guardia)', async () => {
        cameraRepo.findOne.mockResolvedValue({
          id: CAM_ID,
          mountPath: 'porton',
        });

        await service.findAttemptsPage({ cameraId: CAM_ID }, CTX_A);

        expect(lastQb().andWhereCalls).toContainEqual([
          'detection.cameraId IN (:...cameraRefs)',
          { cameraRefs: [CAM_ID, 'porton', 'porton_guardia'] },
        ]);
      });

      it('cameraId que no es UUID se usa tal cual, sin consultar cámaras', async () => {
        await service.findAttemptsPage({ cameraId: 'porton' }, CTX_A);

        expect(cameraRepo.findOne).not.toHaveBeenCalled();
        expect(lastQb().andWhereCalls).toContainEqual([
          'detection.cameraId IN (:...cameraRefs)',
          { cameraRefs: ['porton'] },
        ]);
      });

      describe('search (patente)', () => {
        function plateParam(): unknown {
          const call = lastQb().andWhereCalls.find(([sql]) =>
            sql.includes('LIKE :plateSearch'),
          );
          return call?.[1]?.plateSearch;
        }

        it('se normaliza: mayúsculas, sin espacios ni guiones', async () => {
          await service.findAttemptsPage({ search: ' ab-cd 12 ' }, CTX_A);

          expect(plateParam()).toBe('%ABCD12%');
        });

        it('los comodines de LIKE no sobreviven (se descartan al normalizar)', async () => {
          await service.findAttemptsPage({ search: '%_A\\' }, CTX_A);

          expect(plateParam()).toBe('%A%');
        });

        it('solo símbolos -> no hay filtro de patente', async () => {
          await service.findAttemptsPage({ search: '%%__--' }, CTX_A);

          expect(plateParam()).toBeUndefined();
        });

        it('se acota a 100 caracteres antes de procesar (entrada hostil)', async () => {
          const started = Date.now();
          await service.findAttemptsPage(
            { search: 'a'.repeat(1_000_000) },
            CTX_A,
          );

          expect(plateParam()).toBe(`%${'A'.repeat(100)}%`);
          expect(Date.now() - started).toBeLessThan(500);
        });
      });
    });

    describe('nombre de cámara', () => {
      it('la detección y cada avistamiento traen cameraName; null si la cámara ya no existe', async () => {
        withQb((qb) => {
          qb.rows = [attempt()];
          qb.total = 1;
        });
        cameraRepo.find.mockResolvedValue([
          { id: CAM_ID, name: 'Portón principal' },
        ]);

        const { items } = await service.findAttemptsPage({}, CTX_A);

        expect(items[0].detection?.cameraName).toBe('Portón principal');
        expect(items[0].passage?.sightings).toEqual([
          {
            detectionId: 'det-1',
            cameraId: CAM_ID,
            cameraName: 'Portón principal',
          },
          { detectionId: 'det-2', cameraId: CAM_OTHER, cameraName: null },
        ]);
      });

      it('una sola consulta de nombres para toda la página, solo id y name', async () => {
        withQb((qb) => {
          qb.rows = [attempt(), attempt({ id: 'otro' })];
          qb.total = 2;
        });

        await service.findAttemptsPage({}, CTX_A);

        expect(cameraRepo.find).toHaveBeenCalledTimes(1);
        expect(cameraRepo.find).toHaveBeenCalledWith(
          expect.objectContaining({ select: { id: true, name: true } }),
        );
      });

      it('la cámara guardada por mountPath también resuelve su nombre', async () => {
        withQb((qb) => {
          qb.rows = [
            attempt({
              passageId: null,
              detection: { id: 'det-1', plate: 'ABCD12', cameraId: 'porton' },
            }),
          ];
          qb.total = 1;
        });
        cameraRepo.find.mockResolvedValue([
          { id: CAM_ID, name: 'Portón principal', mountPath: 'porton' },
        ]);

        const { items } = await service.findAttemptsPage({}, CTX_A);

        expect(items[0].detection?.cameraName).toBe('Portón principal');
        expect(items[0].passage).toBeNull();
      });

      it('una página vacía no consulta cámaras', async () => {
        await service.findAttemptsPage({}, CTX_A);

        expect(cameraRepo.find).not.toHaveBeenCalled();
      });
    });

    it('conserva la forma actual del intento (residente, método, decisión) y sin claves de imagen', async () => {
      withQb((qb) => {
        qb.rows = [
          attempt({
            method: 'Patente - Entrada',
            reason: 'ok',
            residente: { id: 'r-1', name: 'Rosa' },
            detection: {
              id: 'det-1',
              plate: 'ABCD12',
              cameraId: CAM_ID,
              plateCropKey: 'org/x/crop.jpg',
              fullFrameKey: 'org/x/frame.jpg',
            },
          }),
        ];
        qb.total = 1;
      });

      const [item] = (await service.findAttemptsPage({}, CTX_A)).items;

      expect(item).toMatchObject({
        id: ATTEMPT_ID,
        method: 'Patente - Entrada',
        decision: 'Permitido',
        residente: { id: 'r-1', name: 'Rosa' },
      });
      expect(item.detection).toMatchObject({ hasCrop: true, hasFrame: true });
      expect(JSON.stringify(item)).not.toContain('org/x/');
    });
  });

  describe('findAttemptById', () => {
    it('devuelve el intento con la misma forma que un item del listado', async () => {
      withQb((qb) => {
        qb.one = attempt();
      });
      cameraRepo.find.mockResolvedValue([
        { id: CAM_ID, name: 'Portón principal' },
      ]);

      const found = await service.findAttemptById(ATTEMPT_ID, CTX_A);

      expect(found.id).toBe(ATTEMPT_ID);
      expect(found.detection?.cameraName).toBe('Portón principal');
      expect(found.passage?.sightings[0].cameraName).toBe('Portón principal');
      expect(lastQb().whereCalls).toEqual([
        ['attempt.id = :attemptId', { attemptId: ATTEMPT_ID }],
      ]);
      expect(lastQb().andWhereCalls).toContainEqual([
        'attempt."organizationId" = :tenantOrgId',
        { tenantOrgId: ORG_A },
      ]);
    });

    it('inexistente o de otro condominio (la consulta no lo devuelve) -> 404', async () => {
      await expect(service.findAttemptById(ATTEMPT_ID, CTX_A)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('un residente sin esa patente en su familia -> 404', async () => {
      usersService.findByFamily.mockResolvedValue([{ id: 'res-1' }]);
      vehiclesService.findByOwnerIds.mockResolvedValue([
        { plate: 'WXYZ98', scopeSince: new Date('2026-10-01T10:00:00Z') },
      ]);
      // La consulta ya filtra por la patente de la familia: no hay fila.
      await expect(
        service.findAttemptById(ATTEMPT_ID, CTX_A, RESIDENT),
      ).rejects.toThrow(NotFoundException);
      expect(lastQb().andWhereCalls).toContainEqual([
        expect.stringContaining('UPPER(detection.plate) = :familyPlate0'),
        expect.objectContaining({ familyPlate0: 'WXYZ98' }),
      ]);
    });

    it('un residente sin familia -> 404 sin consultar', async () => {
      await expect(
        service.findAttemptById(ATTEMPT_ID, CTX_A, {
          userId: 'x',
          familyId: null,
        }),
      ).rejects.toThrow(NotFoundException);
      expect(lastQb().getOne).not.toHaveBeenCalled();
    });
  });

  describe('attemptStats', () => {
    it('total, denied y pending como números', async () => {
      withQb((qb) => {
        qb.raw = { total: '42', denied: '5', pending: '2' };
      });

      await expect(service.attemptStats({}, CTX_A)).resolves.toEqual({
        total: 42,
        denied: 5,
        pending: 2,
      });
    });

    it('sin filas -> ceros', async () => {
      await expect(service.attemptStats({}, CTX_A)).resolves.toEqual({
        total: 0,
        denied: 0,
        pending: 0,
      });
    });

    it('pending cuenta solo los que aún se pueden responder (no vencidos)', async () => {
      await service.attemptStats({}, CTX_A);

      const select = (lastQb().calls.addSelect as string[][])
        .map(([sql]) => sql)
        .join(' | ');
      expect(select).toContain(
        'attempt."expiresAt" IS NULL OR attempt."expiresAt" >= :statsNow',
      );
      expect(lastQb().calls.setParameters[0][0]).toMatchObject({
        deniedDecision: 'Denegado',
        pendingDecision: 'Pendiente',
      });
    });

    it('aplica el rango, el condominio y el alcance por familia', async () => {
      const since = new Date('2026-10-01T10:00:00Z');
      usersService.findByFamily.mockResolvedValue([{ id: 'res-1' }]);
      vehiclesService.findByOwnerIds.mockResolvedValue([
        { plate: 'abcd12', scopeSince: since },
      ]);

      await service.attemptStats({ from: FROM, to: TO }, CTX_A, RESIDENT);

      const where = lastQb().andWhereCalls;
      expect(where).toContainEqual([
        'attempt."organizationId" = :tenantOrgId',
        { tenantOrgId: ORG_A },
      ]);
      expect(where).toContainEqual([
        'attempt.createdAt >= :rangeFrom',
        { rangeFrom: new Date(FROM) },
      ]);
      expect(where).toContainEqual([
        'attempt.createdAt <= :rangeTo',
        { rangeTo: new Date(TO) },
      ]);
      expect(where.some(([sql]) => sql.includes('familyPlate0'))).toBe(true);
    });

    it('residente sin patentes -> ceros sin consultar; rango invertido -> 400', async () => {
      await expect(
        service.attemptStats({}, CTX_A, { userId: 'x', familyId: null }),
      ).resolves.toEqual({ total: 0, denied: 0, pending: 0 });
      expect(lastQb().getRawOne).not.toHaveBeenCalled();

      await expect(
        service.attemptStats({ from: TO, to: FROM }, CTX_A),
      ).rejects.toThrow(BadRequestException);
    });
  });
});

describe('DetectionsController — rutas de trazabilidad de intentos', () => {
  const actor: TenantActor = {
    userId: 'u-1',
    organizationId: ORG_A,
    isSuperAdmin: false,
    permissionNames: new Set(['detections.read', 'condominium.view-all']),
    familyId: null,
  };
  const resident: TenantActor = {
    ...actor,
    permissionNames: new Set(['detections.read']),
    familyId: 'fam-1',
  };
  let plates: {
    findAttemptsPage: jest.Mock;
    findAttemptById: jest.Mock;
    attemptStats: jest.Mock;
  };
  let controller: DetectionsController;

  beforeEach(() => {
    plates = {
      findAttemptsPage: jest.fn().mockResolvedValue({ items: [], total: 0 }),
      findAttemptById: jest.fn(),
      attemptStats: jest
        .fn()
        .mockResolvedValue({ total: 0, denied: 0, pending: 0 }),
    };
    controller = new DetectionsController(
      plates as unknown as DetectionsService,
      {
        getContext: () => Promise.resolve(CTX_A),
      } as unknown as TenantContextService,
      {
        recordAccessHistorySearch: jest.fn().mockResolvedValue(undefined),
      } as unknown as AuditSearchRecorder,
    );
  });

  it('GET plates/attempts/stats se declara ANTES de plates/attempts/:id', () => {
    const order = Object.getOwnPropertyNames(DetectionsController.prototype);
    const path = (method: string): string =>
      Reflect.getMetadata(
        'path',
        (DetectionsController.prototype as unknown as Record<string, object>)[
          method
        ],
      ) as string;

    expect(path('attemptStats')).toBe('plates/attempts/stats');
    expect(path('getAttempt')).toBe('plates/attempts/:id');
    expect(order.indexOf('attemptStats')).toBeLessThan(
      order.indexOf('getAttempt'),
    );
  });

  it.each(['listAttempts', 'attemptStats', 'getAttempt'] as const)(
    '%s exige detections.read',
    (method) => {
      expect(
        handlerMetadata(DetectionsController, method, PERMISSIONS_KEY),
      ).toEqual(['detections.read']);
    },
  );

  // Trazabilidad refresca la lista y los totales cada 15 s: auditarlos
  // inundaba la bitácora. El detalle de UN intento sí queda auditado.
  it.each(['listAttempts', 'attemptStats'] as const)(
    '%s (sondeo) NO se audita',
    (method) => {
      expect(
        handlerMetadata(DetectionsController, method, AUDITABLE_KEY),
      ).toBeUndefined();
    },
  );

  it('getAttempt (un intento concreto) queda auditada', () => {
    expect(
      handlerMetadata(DetectionsController, 'getAttempt', AUDITABLE_KEY),
    ).toMatchObject({ module: 'DETECTIONS', action: 'READ' });
  });

  it('listAttempts pasa query, condominio y alcance por familia', async () => {
    const query = { decision: 'Denegado' as const, limit: 10 };

    await controller.listAttempts(actor, query, REQUEST);
    await controller.listAttempts(resident, query, REQUEST);

    expect(plates.findAttemptsPage).toHaveBeenNthCalledWith(
      1,
      query,
      CTX_A,
      null,
    );
    expect(plates.findAttemptsPage).toHaveBeenNthCalledWith(2, query, CTX_A, {
      userId: 'u-1',
      familyId: 'fam-1',
    });
  });

  it('attemptStats y getAttempt pasan el mismo alcance', async () => {
    plates.findAttemptById.mockResolvedValue({
      id: ATTEMPT_ID,
      residente: null,
    });

    await controller.attemptStats(resident, { from: FROM });
    await controller.getAttempt(ATTEMPT_ID, resident);

    expect(plates.attemptStats).toHaveBeenCalledWith({ from: FROM }, CTX_A, {
      userId: 'u-1',
      familyId: 'fam-1',
    });
    expect(plates.findAttemptById).toHaveBeenCalledWith(ATTEMPT_ID, CTX_A, {
      userId: 'u-1',
      familyId: 'fam-1',
    });
  });

  it('getAttempt propaga el 404 del servicio', async () => {
    plates.findAttemptById.mockRejectedValue(new NotFoundException('x'));

    await expect(controller.getAttempt(ATTEMPT_ID, actor)).rejects.toThrow(
      NotFoundException,
    );
  });
});
