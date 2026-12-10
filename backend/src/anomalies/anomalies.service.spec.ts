import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { FindOperator, Repository } from 'typeorm';
import { AnomaliesService } from './anomalies.service';
import { AnomaliesController } from './anomalies.controller';
import { ServiceApiKeyGuard } from '../auth/guards/service-api-key.guard';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import { AUDITABLE_KEY } from '../audit/decorators/auditable.decorator';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { handlerMetadata } from '../test-utils/handler-metadata';
import { AnomalyEvent } from './entities/anomaly-event.entity';
import { Camera } from '../cameras/entities/camera.entity';
import { VisionAnalysisService } from './services/vision-analysis.service';
import { NotificationsGateway } from '../notifications/notifications.gateway';
import { User } from '../users/entities/user.entity';
import type { MediaService } from '../storage/media.service';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ANOMALY_ID = 'dddddddd-0000-4000-8000-00000000000d';

/**
 * Fase 4 · P5.B: `GET /anomalies` y `GET /anomalies/cameras/:id/zones` se
 * acotan al condominio de la API key de servicio. Antes el listado devolvía
 * las anomalías (con su snapshot) de todos los condominios y la ruta de
 * zonas no tenía ningún guard.
 */
describe('AnomaliesService — lecturas acotadas al condominio de la key (P5.B)', () => {
  const findAndCount = jest.fn();
  const anomalyFind = jest.fn();
  const anomalyFindOne = jest.fn();
  const update = jest.fn();
  const findOne = jest.fn();
  const cameraFind = jest.fn();
  const sendToOrganizationSecurity = jest.fn();
  const userFindOne = jest.fn();
  let service: AnomaliesService;

  beforeEach(() => {
    jest.resetAllMocks();
    cameraFind.mockResolvedValue([]);
    anomalyFind.mockResolvedValue([]);
    service = new AnomaliesService(
      {
        findAndCount,
        find: anomalyFind,
        findOne: anomalyFindOne,
        update,
      } as unknown as Repository<AnomalyEvent>,
      { findOne, find: cameraFind } as unknown as Repository<Camera>,
      {} as VisionAnalysisService,
      { sendToOrganizationSecurity } as unknown as NotificationsGateway,
      {} as MediaService,
      { findOne: userFindOne } as unknown as Repository<User>,
    );
  });

  function actor(overrides: Partial<TenantActor>): TenantActor {
    return {
      userId: 'u-1',
      organizationId: ORG_A,
      isSuperAdmin: false,
      permissionNames: new Set(['detections.read', 'condominium.view-all']),
      familyId: null,
      ...overrides,
    };
  }

  type FindArgs = {
    select: Record<string, boolean>;
    where: Record<string, unknown>;
    take: number;
    skip: number;
    order: Record<string, string>;
  };

  it('P5.C: GET /anomalies (sesión humana) -> solo las del condominio del actor, { items, total }', async () => {
    findAndCount.mockResolvedValue([[{ id: 'a', cameraId: CAM_A }], 7]);

    await expect(service.findAllForActor(actor({}))).resolves.toEqual({
      items: [
        { id: 'a', cameraId: CAM_A, cameraName: null, hasSnapshot: false },
      ],
      total: 7,
    });

    expect(findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: ORG_A },
        take: 50,
        skip: 0,
      }),
    );
  });

  it('el listado NO selecciona la foto (snapshotJpegB64) pero sí los campos de revisión e IA', async () => {
    findAndCount.mockResolvedValue([[], 0]);

    await service.findAllForActor(actor({}));

    const [[options]] = findAndCount.mock.calls as Array<[FindArgs]>;
    expect(options.select).not.toHaveProperty('snapshotJpegB64');
    expect(options.select).toEqual(
      expect.objectContaining({
        id: true,
        status: true,
        aiStatus: true,
        aiFalsePositive: true,
        resolvedAt: true,
        resolutionNote: true,
      }),
    );
  });

  it('filtros status/type/cameraId se combinan con el condominio; paginación con tope de 100', async () => {
    findAndCount.mockResolvedValue([[], 0]);

    await service.findAllForActor(actor({}), {
      status: 'reviewed',
      type: 'loitering',
      cameraId: CAM_A,
      limit: 20,
      offset: 40,
    });
    await service.findAllForActor(actor({}), { limit: 5000 });

    const calls = findAndCount.mock.calls as Array<[FindArgs]>;
    expect(calls[0][0]).toEqual(
      expect.objectContaining({
        where: {
          status: 'reviewed',
          anomalyType: 'loitering',
          cameraId: CAM_A,
          organizationId: ORG_A,
        },
        take: 20,
        skip: 40,
        order: { timestamp: 'DESC', id: 'DESC' },
      }),
    );
    expect(calls[1][0].take).toBe(100);
  });

  describe('hasSnapshot en el listado', () => {
    it('clave de R2 o base64 heredado -> true, sin foto -> false; consulta auxiliar solo por id y sin exponer clave/base64', async () => {
      findAndCount.mockResolvedValue([
        [
          { id: 'with-key', cameraId: CAM_A },
          { id: 'legacy-b64', cameraId: CAM_A },
          { id: 'no-photo', cameraId: CAM_A },
        ],
        3,
      ]);
      // La BD devuelve solo los ids que tienen clave o base64 no nulos.
      anomalyFind.mockResolvedValue([{ id: 'with-key' }, { id: 'legacy-b64' }]);

      const page = await service.findAllForActor(actor({}));

      expect(page.items.map((item) => [item.id, item.hasSnapshot])).toEqual([
        ['with-key', true],
        ['legacy-b64', true],
        ['no-photo', false],
      ]);
      const [[options]] = anomalyFind.mock.calls as Array<
        [{ select: Record<string, boolean> }]
      >;
      expect(options.select).toEqual({ id: true });
      const json = JSON.stringify(page);
      expect(json).not.toContain('snapshotKey');
      expect(json).not.toContain('snapshotJpegB64');
    });

    it('página vacía: no hace la consulta de presencia', async () => {
      findAndCount.mockResolvedValue([[], 0]);

      await service.findAllForActor(actor({}));

      expect(anomalyFind).not.toHaveBeenCalled();
    });
  });

  describe('cameraName (nombre actual de la cámara)', () => {
    it('cada item del listado trae el nombre de su cámara (una sola consulta) o null si ya no existe', async () => {
      findAndCount.mockResolvedValue([
        [
          { id: 'a', cameraId: CAM_A },
          { id: 'b', cameraId: CAM_B },
          { id: 'c', cameraId: CAM_A },
        ],
        3,
      ]);
      cameraFind.mockResolvedValue([{ id: CAM_A, name: 'Portón principal' }]);

      const page = await service.findAllForActor(actor({}));

      expect(page.items.map((item) => item.cameraName)).toEqual([
        'Portón principal',
        null,
        'Portón principal',
      ]);
      expect(cameraFind).toHaveBeenCalledTimes(1);
      expect(cameraFind).toHaveBeenCalledWith(
        expect.objectContaining({ select: { id: true, name: true } }),
      );
    });

    it('una página vacía no consulta cámaras', async () => {
      findAndCount.mockResolvedValue([[], 0]);

      await service.findAllForActor(actor({}));

      expect(cameraFind).not.toHaveBeenCalled();
    });

    it('el detalle también trae cameraName', async () => {
      anomalyFindOne.mockResolvedValue({
        id: ANOMALY_ID,
        organizationId: ORG_A,
        cameraId: CAM_A,
        resolvedById: null,
        snapshotKey: null,
        snapshotJpegB64: null,
      });
      cameraFind.mockResolvedValue([{ id: CAM_A, name: 'Portón principal' }]);

      const detail = await service.findOneForActor(ANOMALY_ID, actor({}));

      expect(detail.cameraName).toBe('Portón principal');
    });

    it('el detalle de una cámara que ya no existe -> cameraName null', async () => {
      anomalyFindOne.mockResolvedValue({
        id: ANOMALY_ID,
        organizationId: ORG_A,
        cameraId: CAM_A,
        resolvedById: null,
        snapshotKey: null,
        snapshotJpegB64: null,
      });

      const detail = await service.findOneForActor(ANOMALY_ID, actor({}));

      expect(detail.cameraName).toBeNull();
    });
  });

  describe('from, to y search', () => {
    type WhereWithOperators = {
      timestamp?: FindOperator<Date>;
      aiReasoning?: FindOperator<string>;
    };

    async function whereFor(
      query: Parameters<AnomaliesService['findAllForActor']>[1],
    ): Promise<WhereWithOperators> {
      findAndCount.mockResolvedValue([[], 0]);
      await service.findAllForActor(actor({}), query);
      const [[options]] = findAndCount.mock.calls as Array<
        [{ where: WhereWithOperators }]
      >;
      return options.where;
    }

    it('from y to -> rango inclusivo sobre timestamp', async () => {
      const where = await whereFor({
        from: '2026-12-04T00:00:00.000Z',
        to: '2026-12-04T23:59:59.999Z',
      });

      expect(where.timestamp?.type).toBe('between');
      expect(where.timestamp?.value).toEqual([
        new Date('2026-12-04T00:00:00.000Z'),
        new Date('2026-12-04T23:59:59.999Z'),
      ]);
    });

    it('solo from -> >=; solo to -> <=', async () => {
      const onlyFrom = await whereFor({ from: '2026-12-04T00:00:00.000Z' });
      expect(onlyFrom.timestamp?.type).toBe('moreThanOrEqual');

      findAndCount.mockClear();
      const onlyTo = await whereFor({ to: '2026-12-04T23:59:59.999Z' });
      expect(onlyTo.timestamp?.type).toBe('lessThanOrEqual');
    });

    it('from posterior a to -> 400 sin consultar', async () => {
      await expect(
        service.findAllForActor(actor({}), {
          from: '2026-12-05T00:00:00.000Z',
          to: '2026-12-04T00:00:00.000Z',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(findAndCount).not.toHaveBeenCalled();
    });

    it('search -> ILIKE contiene, sobre el razonamiento de la IA', async () => {
      const where = await whereFor({ search: 'persona saltando' });

      expect(where.aiReasoning?.type).toBe('ilike');
      expect(where.aiReasoning?.value).toBe('%persona saltando%');
    });

    it('search escapa los comodines de LIKE y la barra invertida', async () => {
      const where = await whereFor({ search: '50%_\\x' });

      expect(where.aiReasoning?.value).toBe('%50\\%\\_\\\\x%');
    });

    it('search se acota a 100 caracteres y uno vacío o en blanco se ignora', async () => {
      const long = await whereFor({ search: 'a'.repeat(5000) });
      expect(long.aiReasoning?.value).toBe(`%${'a'.repeat(100)}%`);

      findAndCount.mockClear();
      const blank = await whereFor({ search: '   ' });
      expect(blank.aiReasoning).toBeUndefined();
    });

    it('los filtros nuevos se combinan con el condominio del actor', async () => {
      const where = await whereFor({
        from: '2026-12-04T00:00:00.000Z',
        search: 'x',
      });

      expect(where).toMatchObject({ organizationId: ORG_A });
    });
  });

  it('P5.C: super-admin -> las de todos los condominios', async () => {
    findAndCount.mockResolvedValue([[], 0]);

    await service.findAllForActor(
      actor({ organizationId: null, isSuperAdmin: true }),
    );

    expect(findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ where: {} }),
    );
  });

  it('P5.C: actor sin condominio -> ninguna fila (In([]), sin el cajón nulo)', async () => {
    findAndCount.mockResolvedValue([[], 0]);

    await service.findAllForActor(actor({ organizationId: null }));

    const [[options]] = findAndCount.mock.calls as Array<
      [{ where: { organizationId: unknown } }]
    >;
    const where = options.where;
    expect(where.organizationId).toBeInstanceOf(FindOperator);
    expect((where.organizationId as FindOperator<string>).type).toBe('in');
  });

  it('P5.C: sin condominium.view-all (Residente con detections.read) -> página vacía, sin consultar', async () => {
    await expect(
      service.findAllForActor(
        actor({ permissionNames: new Set(['detections.read']) }),
      ),
    ).resolves.toEqual({ items: [], total: 0 });
    expect(findAndCount).not.toHaveBeenCalled();
  });

  describe('findOneForActor: resolvedByName', () => {
    it('devuelve el nombre de quien resolvió, o null si no hay resolvedById', async () => {
      anomalyFindOne
        .mockResolvedValueOnce({ id: ANOMALY_ID, resolvedById: 'u-9' })
        .mockResolvedValueOnce({ id: ANOMALY_ID, resolvedById: null });
      userFindOne.mockResolvedValue({ id: 'u-9', name: 'Beto' });

      await expect(
        service.findOneForActor(ANOMALY_ID, actor({})),
      ).resolves.toEqual(expect.objectContaining({ resolvedByName: 'Beto' }));
      await expect(
        service.findOneForActor(ANOMALY_ID, actor({})),
      ).resolves.toEqual(expect.objectContaining({ resolvedByName: null }));
      expect(userFindOne).toHaveBeenCalledTimes(1);
    });

    it('usuario borrado -> null', async () => {
      anomalyFindOne.mockResolvedValue({ id: ANOMALY_ID, resolvedById: 'u-9' });
      userFindOne.mockResolvedValue(null);

      await expect(
        service.findOneForActor(ANOMALY_ID, actor({})),
      ).resolves.toEqual(expect.objectContaining({ resolvedByName: null }));
    });
  });

  describe('updateStatus (PATCH /anomalies/:id/status)', () => {
    const row = { id: ANOMALY_ID, organizationId: ORG_A, status: 'open' };

    it('revisada: guarda quién, cuándo y la nota (recortada); devuelve la fila sin foto', async () => {
      anomalyFindOne
        .mockResolvedValueOnce({ id: ANOMALY_ID, status: 'open' })
        .mockResolvedValueOnce({
          ...row,
          status: 'reviewed',
          resolvedById: 'admin-1',
          suspicionLevel: 'HIGH',
          aiReasoning: 'r',
          aiFalsePositive: false,
          aiStatus: 'done',
        });
      update.mockResolvedValue({ affected: 1 });
      userFindOne.mockResolvedValue({ id: 'admin-1', name: 'Ana Admin' });

      const result = await service.updateStatus(
        ANOMALY_ID,
        { status: 'reviewed', note: '  era el jardinero  ' },
        actor({ userId: 'admin-1' }),
      );

      expect(update).toHaveBeenCalledWith(
        { id: ANOMALY_ID, organizationId: ORG_A },
        {
          status: 'reviewed',
          resolvedById: 'admin-1',
          resolvedAt: expect.any(Date) as Date,
          resolutionNote: 'era el jardinero',
        },
      );
      expect(result.previousStatus).toBe('open');
      expect(result.anomaly).toEqual(
        expect.objectContaining({
          ...row,
          status: 'reviewed',
          resolvedByName: 'Ana Admin',
        }),
      );
      // Solo se pide el nombre del usuario (nada de email ni otros datos).
      expect(userFindOne).toHaveBeenCalledWith({
        where: { id: 'admin-1' },
        select: { id: true, name: true },
      });
      // Los demás clientes del condominio ven el cambio.
      expect(sendToOrganizationSecurity).toHaveBeenCalledWith(
        ORG_A,
        'security:anomaly_updated',
        {
          anomalyId: ANOMALY_ID,
          aiStatus: 'done',
          severity: 'HIGH',
          reasoning: 'r',
          aiFalsePositive: false,
          status: 'reviewed',
        },
      );
      // La relectura tampoco trae la foto.
      const lastCall = anomalyFindOne.mock.calls[1] as [FindArgs];
      expect(lastCall[0].select).not.toHaveProperty('snapshotJpegB64');
    });

    it.each(['dismissed', 'false_alarm'] as const)(
      '%s sin nota -> resolutionNote null',
      async (status) => {
        anomalyFindOne
          .mockResolvedValueOnce({ id: ANOMALY_ID })
          .mockResolvedValueOnce({ ...row, status });

        await service.updateStatus(ANOMALY_ID, { status }, actor({}));

        expect(update).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ status, resolutionNote: null }),
        );
      },
    );

    it('nota solo de espacios -> null', async () => {
      anomalyFindOne.mockResolvedValue({ id: ANOMALY_ID });

      await service.updateStatus(
        ANOMALY_ID,
        { status: 'dismissed', note: '   ' },
        actor({}),
      );

      expect(update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ resolutionNote: null }),
      );
    });

    it('volver a open limpia resolvedAt y resolvedById', async () => {
      anomalyFindOne.mockResolvedValue({ id: ANOMALY_ID });

      await service.updateStatus(ANOMALY_ID, { status: 'open' }, actor({}));

      expect(update).toHaveBeenCalledWith(expect.anything(), {
        status: 'open',
        resolvedById: null,
        resolvedAt: null,
        resolutionNote: null,
      });
    });

    it('anomalía ajena o inexistente -> 404 sin actualizar (la búsqueda va acotada al condominio)', async () => {
      anomalyFindOne.mockResolvedValue(null);

      await expect(
        service.updateStatus(ANOMALY_ID, { status: 'reviewed' }, actor({})),
      ).rejects.toThrow(NotFoundException);
      expect(anomalyFindOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: ANOMALY_ID, organizationId: ORG_A },
        }),
      );
      expect(update).not.toHaveBeenCalled();
    });

    it('sin condominium.view-all -> 404 sin consultar', async () => {
      await expect(
        service.updateStatus(
          ANOMALY_ID,
          { status: 'reviewed' },
          actor({ permissionNames: new Set(['anomalies.resolve']) }),
        ),
      ).rejects.toThrow(NotFoundException);
      expect(anomalyFindOne).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });
  });

  it('zonas de una cámara de OTRO condominio -> 404', async () => {
    findOne.mockResolvedValue(null);

    await expect(
      service.getCameraZones(`${CAM_B}_guardia`, ORG_A),
    ).rejects.toThrow(NotFoundException);
    expect(findOne).toHaveBeenCalledWith({
      where: [
        { id: CAM_B, organizationId: ORG_A },
        { mountPath: CAM_B, organizationId: ORG_A },
      ],
    });
  });

  it('zonas por mountPath: también acotadas al condominio de la key', async () => {
    const zones = [
      {
        points: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
        ],
        type: 'loitering',
        loiterSeconds: 30,
      },
    ];
    findOne.mockResolvedValue({
      id: CAM_A,
      enableGuardian: true,
      guardianZones: zones,
    });

    await expect(service.getCameraZones('patio', ORG_A)).resolves.toEqual({
      id: CAM_A,
      enableGuardian: true,
      guardianZones: zones,
      passageLine: null,
      faceMode: 'off',
    });
    expect(findOne).toHaveBeenCalledWith({
      where: [{ mountPath: 'patio', organizationId: ORG_A }],
    });
  });

  it('zonas: suma passageLine (la línea de paso de la bitácora peatonal) o null (contrato pedestrian-passage.json)', async () => {
    const passageLine = {
      from: { x: 0.3, y: 0.6 },
      to: { x: 0.7, y: 0.6 },
      exitSide: 'left',
    };
    findOne.mockResolvedValue({
      id: CAM_A,
      enableGuardian: true,
      guardianZones: [],
      guardianPassageLine: passageLine,
    });

    await expect(service.getCameraZones(CAM_A, ORG_A)).resolves.toEqual({
      id: CAM_A,
      enableGuardian: true,
      guardianZones: [],
      passageLine,
      faceMode: 'off',
    });

    // Fila legacy sin la columna (undefined) y fila con null: ambas null.
    findOne.mockResolvedValue({
      id: CAM_A,
      enableGuardian: false,
      guardianZones: null,
    });
    await expect(service.getCameraZones(CAM_A, ORG_A)).resolves.toEqual({
      id: CAM_A,
      enableGuardian: false,
      guardianZones: [],
      passageLine: null,
      faceMode: 'off',
    });
  });

  it('zonas: suma faceMode (nivel del módulo de rostro de la cámara; contrato pedestrian-passage.json)', async () => {
    findOne.mockResolvedValue({
      id: CAM_A,
      enableGuardian: true,
      guardianZones: [],
      guardianPassageLine: null,
      guardianFaceMode: 'bestshot',
    });

    await expect(service.getCameraZones(CAM_A, ORG_A)).resolves.toMatchObject({
      faceMode: 'bestshot',
    });
  });

  it('zonas: una fila anterior a la columna (sin guardianFaceMode) cuenta como off', async () => {
    findOne.mockResolvedValue({
      id: CAM_A,
      enableGuardian: true,
      guardianZones: [],
    });

    await expect(service.getCameraZones(CAM_A, ORG_A)).resolves.toMatchObject({
      faceMode: 'off',
    });
  });
});

describe('AnomaliesController — credenciales (P5.B / P5.C)', () => {
  it('GET /anomalies/cameras/:id/zones exige la API key de servicio (el Guardián)', () => {
    expect(
      handlerMetadata(AnomaliesController, 'getCameraZones', GUARDS_METADATA),
    ).toEqual([ServiceApiKeyGuard]);
  });

  it('P5.C: GET /anomalies pasa a sesión humana (AuthGuard + AuthorizationGuard, detections.read)', () => {
    expect(
      handlerMetadata(AnomaliesController, 'getAnomalies', GUARDS_METADATA),
    ).toEqual([AuthGuard, AuthorizationGuard]);
    expect(
      handlerMetadata(AnomaliesController, 'getAnomalies', PERMISSIONS_KEY),
    ).toEqual(['detections.read']);
  });

  it('PATCH /anomalies/:id/status: sesión humana, permiso anomalies.resolve y auditoría', () => {
    expect(
      handlerMetadata(
        AnomaliesController,
        'updateAnomalyStatus',
        GUARDS_METADATA,
      ),
    ).toEqual([AuthGuard, AuthorizationGuard]);
    expect(
      handlerMetadata(
        AnomaliesController,
        'updateAnomalyStatus',
        PERMISSIONS_KEY,
      ),
    ).toEqual(['anomalies.resolve']);
    expect(
      handlerMetadata(
        AnomaliesController,
        'updateAnomalyStatus',
        AUDITABLE_KEY,
      ),
    ).toEqual(
      expect.objectContaining({
        entityType: 'AnomalyEvent',
      }),
    );
  });

  it('POST /anomalies sigue con la API key de servicio (ingesta del worker)', () => {
    expect(
      handlerMetadata(AnomaliesController, 'handleAnomaly', GUARDS_METADATA),
    ).toEqual([ServiceApiKeyGuard]);
  });

  it('GET /anomalies pasa el actor; las zonas, el condominio de la key', async () => {
    const anomaliesService = {
      findAllForActor: jest.fn().mockResolvedValue({ items: [], total: 0 }),
      updateStatus: jest.fn().mockResolvedValue({
        anomaly: { id: ANOMALY_ID, status: 'reviewed' },
        previousStatus: 'open',
      }),
      getCameraZones: jest.fn().mockResolvedValue({}),
    };
    const controller = new AnomaliesController(
      anomaliesService as unknown as AnomaliesService,
    );
    const actor: TenantActor = {
      userId: 'u-1',
      organizationId: ORG_A,
      isSuperAdmin: false,
      permissionNames: new Set(['detections.read']),
      familyId: null,
    };
    const req = {
      serviceKey: { keyId: 'k', organizationId: ORG_A, ownerUserId: 'u' },
    };

    const auditReq: { auditNewValue?: unknown } = {};
    await controller.getAnomalies(actor, { status: 'open' });
    await controller.updateAnomalyStatus(
      ANOMALY_ID,
      { status: 'reviewed', note: 'ok' },
      actor,
      auditReq,
    );
    await controller.getCameraZones(req, CAM_B);

    // Auditoría: solo { status, previousStatus }, nunca la nota.
    expect(auditReq.auditNewValue).toEqual({
      status: 'reviewed',
      previousStatus: 'open',
    });

    expect(anomaliesService.findAllForActor).toHaveBeenCalledWith(actor, {
      status: 'open',
    });
    expect(anomaliesService.updateStatus).toHaveBeenCalledWith(
      ANOMALY_ID,
      { status: 'reviewed', note: 'ok' },
      actor,
    );
    expect(anomaliesService.getCameraZones).toHaveBeenCalledWith(CAM_B, ORG_A);
  });

  it('zonas sin condominio de key (handler sin guard) -> 403, fail-closed', async () => {
    const controller = new AnomaliesController({} as AnomaliesService);

    await expect(controller.getCameraZones({}, CAM_B)).rejects.toThrow(
      ForbiddenException,
    );
  });
});
