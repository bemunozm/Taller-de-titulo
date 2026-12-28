import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ForbiddenException, Scope } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ContextIdFactory } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, type Repository } from 'typeorm';
import {
  buildTypeOrmOptions,
  readerFromEnv,
} from '../database/typeorm-options';
import type { Camera } from '../cameras/entities/camera.entity';
import type { LprSettings } from '../cameras/lpr-settings';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { DashboardMetricsService } from '../dashboard/metrics/metrics.service';
import { LprMetrics } from '../dashboard/metrics/lpr-metrics';
import { AnomalyEvent } from '../anomalies/entities/anomaly-event.entity';
import { PedestrianPassage } from '../pedestrian-passages/entities/pedestrian-passage.entity';
import { Visit } from '../visits/entities/visit.entity';
import { parseMetricsDaytimeBand } from '../config/env.validation';
import {
  batchStatement,
  mediaApplyStatement,
  mediaBatchStatement,
  SET_BASED_SWEEPS,
} from '../privacy/retention-sql';
import { createErasureTransaction } from '../privacy/erasure.repository';
import { plateKey } from '../privacy/privacy-identifiers';
import { HubGateway, type DoorOpenConfirmation } from '../hub/hub.gateway';
import { DoorOpenAuditor } from '../hub/door-open-auditor';
import { HubAuthFailureLimiter } from '../hub/hub-auth-failure-limiter';
import { HubCredentialCache } from '../hub/hub-credential-cache';
import { HubEventAuditor } from '../hub/hub-event-auditor';
import { Hub, HubType } from '../hub/entities/hub.entity';
import { Camera as CameraEntity } from '../cameras/entities/camera.entity';
import { MediaService } from '../storage/media.service';
import { GateSafetyService } from '../gate-safety/gate-safety.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import { VisitsService } from '../visits/visits.service';
import type { Vehicle } from '../vehicles/entities/vehicle.entity';
import {
  CrossingRecountService,
  RECOUNT_BATCH_SIZE,
} from './crossing-recount.service';
import { DetectionsService } from './detections.service';
import { OpenConfirmationRecorder } from './open-confirmation.recorder';
import { AccessAttempt } from './entities/access-attempt.entity';
import { PlateDetection } from './entities/plate-detection.entity';
import { VehicleCrossing } from './entities/vehicle-crossing.entity';
import { VehiclePassage } from './entities/vehicle-passage.entity';
import {
  asGateSafetyService,
  createGateSafetyDouble,
} from './gate-safety.double';
import { asMediaService, createMediaDouble } from './media.double';
import type { CreateVehicleCrossingDto } from './dto/create-vehicle-crossing.dto';
import { VehicleCrossingsService } from './vehicle-crossings.service';
import { VehiclePassagesService } from './vehicle-passages.service';

/**
 * Cruces de vehículo, vinculación con pasadas, tiempos de apertura, métricas
 * LPR y retención/supresión contra un Postgres REAL (índice único parcial,
 * `FOR UPDATE SKIP LOCKED`, SQL de las métricas). Se salta sin
 * `PASSAGES_IT_DB`: apunta a una BD TEMPORAL con las migraciones aplicadas
 * (`node scripts/gate-db.cjs create` + `npm run migration:run` con `DB_NAME`).
 */
const databaseName = process.env.PASSAGES_IT_DB;
const suite = databaseName ? describe : describe.skip;

const noConfig = { get: () => undefined } as unknown as ConfigService;
/** JPEG mínimo válido para las reglas de ingesta (empieza con /9j/). */
const TINY_JPEG_B64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]).toString('base64');
const LINE = {
  from: { x: 0.1, y: 0.5 },
  to: { x: 0.9, y: 0.5 },
  exitSide: 'right',
} as const;

interface FakeCamera {
  id: string;
  name: string;
  mountPath: string;
  organizationId: string;
  active: boolean;
  enableLpr: boolean;
  lprSettings: LprSettings | null;
}

suite('Cruces de vehículo y métricas LPR (Postgres real)', () => {
  jest.setTimeout(60_000);

  let dataSource: DataSource;
  let crossingsRepo: Repository<VehicleCrossing>;
  let attemptsRepo: Repository<AccessAttempt>;
  let detectionsRepo: Repository<PlateDetection>;
  let passagesRepo: Repository<VehiclePassage>;

  let orgId: string;
  let otherOrgId: string;
  let cameras: Map<string, FakeCamera>;
  let gate: FakeCamera; // cuenta el tráfico (Portón HD)
  let street: FakeCamera; // no cuenta (calle)
  let access: FakeCamera; // decide acceso y cuenta
  let media: ReturnType<typeof createMediaDouble>;
  let crossings: VehicleCrossingsService;
  let detections: DetectionsService;
  let sendDoorOpen: jest.Mock;
  let confirmListener: ((c: DoorOpenConfirmation) => void) | null;
  let openConfirmations: OpenConfirmationRecorder;
  let recount: CrossingRecountService;
  let uid: number;
  let plateCounter: number;

  const camerasRepo = () =>
    ({
      findOne: jest.fn(
        ({ where }: { where: { id?: string; mountPath?: string } }) =>
          Promise.resolve(
            [...cameras.values()].find(
              (c) =>
                (where.id !== undefined && c.id === where.id) ||
                (where.mountPath !== undefined &&
                  c.mountPath === where.mountPath),
            ) ?? null,
          ),
      ),
      find: jest.fn(() => Promise.resolve([...cameras.values()])),
    }) as unknown as Repository<Camera>;

  const makeCamera = (
    name: string,
    mountPath: string,
    lprSettings: LprSettings | null,
    organizationId = orgId,
  ): FakeCamera => {
    const camera = {
      id: randomUUID(),
      name,
      mountPath,
      organizationId,
      active: true,
      enableLpr: true,
      lprSettings,
    };
    cameras.set(camera.id, camera);
    return camera;
  };

  beforeAll(async () => {
    const options = buildTypeOrmOptions(
      readerFromEnv({ ...process.env, DB_NAME: databaseName }),
    );
    dataSource = new DataSource(options);
    await dataSource.initialize();
    crossingsRepo = dataSource.getRepository(VehicleCrossing);
    attemptsRepo = dataSource.getRepository(AccessAttempt);
    detectionsRepo = dataSource.getRepository(PlateDetection);
    passagesRepo = dataSource.getRepository(VehiclePassage);
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  beforeEach(() => {
    orgId = randomUUID();
    otherOrgId = randomUUID();
    cameras = new Map();
    uid = 1;
    plateCounter = 0;
    gate = makeCamera('Portón HD', 'porton-hd', {
      action: 'register',
      direction: 'both',
      directionLine: LINE,
      countsTraffic: true,
    });
    street = makeCamera('Calle', 'calle', {
      action: 'register',
      directionLine: LINE,
    });
    access = makeCamera('Acceso', 'acceso', {
      action: 'access',
      directionLine: LINE,
      countsTraffic: true,
    });
    media = createMediaDouble();
    sendDoorOpen = jest.fn().mockReturnValue(1);
    confirmListener = null;
    const cameraRepository = camerasRepo();
    crossings = new VehicleCrossingsService(
      crossingsRepo,
      cameraRepository,
      dataSource,
      asMediaService(media),
      noConfig,
    );
    const resident = {
      id: randomUUID(),
      active: true,
      accessLevel: 'residente',
      ownerId: randomUUID(),
      owner: null,
    } as unknown as Vehicle;
    const hubDouble = {
      sendDoorOpen,
      onDoorOpenConfirmed: (listener: (c: DoorOpenConfirmation) => void) => {
        confirmListener = listener;
        return () => undefined;
      },
    } as unknown as HubGateway;
    openConfirmations = new OpenConfirmationRecorder(attemptsRepo, hubDouble);
    openConfirmations.onModuleInit();
    recount = new CrossingRecountService(
      cameraRepository,
      crossingsRepo,
      crossings,
    );
    detections = new DetectionsService(
      detectionsRepo,
      attemptsRepo,
      cameraRepository,
      {
        findByPlate: jest.fn().mockResolvedValue(resident),
      } as unknown as VehiclesService,
      {
        notifyByRoleForOrganization: jest.fn().mockResolvedValue([]),
        notify: jest.fn().mockResolvedValue([]),
      } as unknown as NotificationsService,
      {
        isActiveMemberOfOrganization: jest.fn().mockResolvedValue(true),
      } as unknown as UsersService,
      hubDouble,
      { record: jest.fn() } as unknown as DoorOpenAuditor,
      {
        validateAccess: jest.fn(),
        checkOut: jest.fn(),
      } as unknown as VisitsService,
      asMediaService(media),
      noConfig,
      new VehiclePassagesService(dataSource, noConfig),
      asGateSafetyService(createGateSafetyDouble()),
      crossings,
      openConfirmations,
    );
  });

  afterEach(async () => {
    await detections.flushImageUploads();
    await crossings.flush();
    await openConfirmations.flush();
    await recount.flush();
    for (const org of [orgId, otherOrgId]) {
      await dataSource.query(
        `DELETE FROM "vehicle_crossings" WHERE "organizationId" = $1`,
        [org],
      );
      await dataSource.query(
        `DELETE FROM "access_attempts" WHERE "organizationId" = $1`,
        [org],
      );
      await dataSource.query(
        `DELETE FROM "plate_detections" WHERE "organizationId" = $1`,
        [org],
      );
      await dataSource.query(
        `DELETE FROM "vehicle_passages" WHERE "organizationId" = $1`,
        [org],
      );
    }
  });

  const newPlate = (): string =>
    `T${(++plateCounter).toString().padStart(2, '0')}${randomUUID()
      .replace(/[^0-9A-F]/gi, '')
      .slice(0, 3)
      .toUpperCase()}`;

  /** Una lectura de patente (pasada) por la ingesta real. */
  const readPlate = (
    camera: FakeCamera,
    plate: string,
    direction: 'entry' | 'exit' = 'entry',
    extraMeta: Record<string, unknown> = {},
  ) =>
    detections.createDetection(
      {
        cameraId: camera.mountPath,
        plate,
        meta: { direction, direction_source: 'line', ...extraMeta },
      },
      camera.organizationId,
    );

  const crossingDto = (
    camera: FakeCamera,
    over: Partial<CreateVehicleCrossingDto> = {},
  ): CreateVehicleCrossingDto => {
    const crossedAt = over.crossedAt ?? Date.now() - 1000;
    return {
      cameraId: camera.mountPath,
      vehicleUid: uid++,
      direction: 'entry',
      crossedAt,
      firstSeenAt: crossedAt - 2000,
      ...over,
    };
  };

  const ingest = (
    camera: FakeCamera,
    over: Partial<CreateVehicleCrossingDto> = {},
  ) => crossings.ingest(crossingDto(camera, over), camera.organizationId);

  const row = async (id: string): Promise<VehicleCrossing> =>
    await crossingsRepo.findOneByOrFail({ id });

  // ------------------------------------------------------------ vinculación
  describe('vinculación con las pasadas', () => {
    it('con patente en el evento: readBy=self y se enlaza a la pasada de esa patente', async () => {
      const plate = newPlate();
      await readPlate(gate, plate);
      const result = await ingest(gate, { plate });
      expect(result).toMatchObject({ readBy: 'self', counted: true });
      const [passage] = await passagesRepo.find({
        where: { organizationId: orgId },
      });
      expect(result.passageId).toBe(passage.id);
    });

    it('sin patente y la pasada la leyó la MISMA cámara: readBy=self', async () => {
      await readPlate(gate, newPlate());
      const result = await ingest(gate);
      expect(result.readBy).toBe('self');
      expect(result.passageId).not.toBeNull();
    });

    it('sin patente y la pasada la leyó OTRA cámara: readBy=other_camera', async () => {
      await readPlate(street, newPlate());
      const result = await ingest(gate);
      expect(result).toMatchObject({ readBy: 'other_camera', counted: true });
      expect(result.passageId).not.toBeNull();
    });

    it('sin pasada en la ventana: readBy=none', async () => {
      const result = await ingest(gate);
      expect(result).toMatchObject({ readBy: 'none', passageId: null });
    });

    it('sentido distinto no se vincula', async () => {
      await readPlate(street, newPlate(), 'exit');
      const result = await ingest(gate, { direction: 'entry' });
      expect(result.readBy).toBe('none');
    });

    it('fuera de la ventana (±30 s) no se vincula', async () => {
      await readPlate(street, newPlate());
      const result = await ingest(gate, { crossedAt: Date.now() - 5 * 60_000 });
      expect(result.readBy).toBe('none');
    });

    it('otro condominio no se vincula', async () => {
      const foreign = makeCamera(
        'Ajena',
        'ajena',
        { action: 'register', directionLine: LINE, countsTraffic: true },
        otherOrgId,
      );
      await readPlate(foreign, newPlate());
      const result = await ingest(gate);
      expect(result.readBy).toBe('none');
    });

    it('re-vinculación tardía: el cruce llega ANTES que la pasada y se enlaza al crearse', async () => {
      const early = await ingest(gate);
      expect(early.readBy).toBe('none');
      await readPlate(street, newPlate());
      await crossings.flush();
      const linked = await row(early.id);
      expect(linked.readBy).toBe('other_camera');
      expect(linked.passageId).not.toBeNull();
    });

    it('re-vinculación tardía de un cruce con patente (self sin pasada) cuando llega su pasada', async () => {
      const plate = newPlate();
      const early = await ingest(gate, { plate });
      expect(early).toMatchObject({ readBy: 'self', passageId: null });
      await readPlate(gate, plate);
      await crossings.flush();
      const linked = await row(early.id);
      expect(linked.readBy).toBe('self');
      expect(linked.passageId).not.toBeNull();
    });

    it('una pasada nunca se enlaza a dos cruces (secuencial)', async () => {
      await readPlate(street, newPlate());
      const first = await ingest(gate);
      const second = await ingest(gate);
      expect(first.readBy).toBe('other_camera');
      expect(second).toMatchObject({ readBy: 'none', passageId: null });
    });

    it('una pasada nunca se enlaza a dos cruces (5 ingestas simultáneas)', async () => {
      await readPlate(street, newPlate());
      const results = await Promise.all(
        Array.from({ length: 5 }, () => ingest(gate)),
      );
      expect(results.filter((r) => r.passageId !== null)).toHaveLength(1);
      expect(
        await dataSource.query<Array<{ n: number }>>(
          `SELECT count(*)::int AS n FROM "vehicle_crossings" WHERE "organizationId" = $1 AND "passageId" IS NOT NULL`,
          [orgId],
        ),
      ).toEqual([{ n: 1 }]);
    });

    it('re-vinculación concurrente: dos pasadas simultáneas toman un cruce cada una, sin repetir', async () => {
      const a = await ingest(gate);
      const b = await ingest(gate);
      await Promise.all([
        readPlate(street, newPlate()),
        readPlate(street, newPlate()),
      ]);
      await crossings.flush();
      const rows = await crossingsRepo.find({
        where: { organizationId: orgId },
      });
      const passageIds = rows.map((r) => r.passageId).filter((p) => p !== null);
      expect(new Set(passageIds).size).toBe(passageIds.length);
      expect(passageIds).toHaveLength(2);
      expect([a.id, b.id].sort()).toEqual(rows.map((r) => r.id).sort());
    });

    it('el índice único de la BD impide el doble enlace aunque el código fallara', async () => {
      await readPlate(street, newPlate());
      const linked = await ingest(gate);
      const other = await ingest(gate);
      await expect(
        dataSource.query(
          `UPDATE "vehicle_crossings" SET "passageId" = $1 WHERE "id" = $2`,
          [linked.passageId, other.id],
        ),
      ).rejects.toMatchObject({ code: '23505' });
    });

    it('una cámara que NO cuenta guarda counted=false y no consume la pasada', async () => {
      await readPlate(gate, newPlate());
      const diagnostic = await ingest(street);
      expect(diagnostic).toMatchObject({
        counted: false,
        readBy: 'none',
        passageId: null,
      });
      const counted = await ingest(gate);
      expect(counted.passageId).not.toBeNull(); // la pasada seguía libre
    });

    it('con patente y cámara que no cuenta: readBy=self sin enlazar', async () => {
      const plate = newPlate();
      await readPlate(gate, plate);
      const result = await ingest(street, { plate });
      expect(result).toMatchObject({
        counted: false,
        readBy: 'self',
        passageId: null,
      });
    });
  });

  // ----------------------------------------------- ventana asimétrica
  describe('ventana asimétrica (lectura antes del cruce)', () => {
    /** Lectura de una cámara con la pasada situada en `at` (ms epoch). */
    const passageAt = async (
      camera: FakeCamera,
      at: number,
      direction: 'entry' | 'exit' = 'entry',
    ): Promise<string> => {
      const result = await readPlate(camera, newPlate(), direction);
      await crossings.flush();
      const { id } = (result as { passage: { id: string } }).passage;
      await passagesRepo.update(id, {
        firstSeenAt: new Date(at),
        lastSeenAt: new Date(at),
      });
      return id;
    };
    const cross = (
      firstSeenAt: number,
      direction: 'entry' | 'exit' = 'entry',
    ) =>
      ingest(gate, { firstSeenAt, crossedAt: firstSeenAt + 5000, direction });

    it('entrada con espera: leída 47 s antes de que el cruce aparezca -> other_camera', async () => {
      const seen = Date.now() - 10_000;
      const passageId = await passageAt(street, seen - 47_000);
      expect(await cross(seen)).toMatchObject({
        readBy: 'other_camera',
        passageId,
      });
    });

    it('salida: leída en el estacionamiento 41 s antes -> other_camera', async () => {
      const seen = Date.now() - 10_000;
      const passageId = await passageAt(street, seen - 41_000, 'exit');
      expect(await cross(seen, 'exit')).toMatchObject({
        readBy: 'other_camera',
        passageId,
      });
    });

    it('más de 180 s antes no se vincula', async () => {
      const seen = Date.now() - 10_000;
      await passageAt(street, seen - 181_000);
      expect((await cross(seen)).readBy).toBe('none');
    });

    it('leída 40 s DESPUÉS del cruce no se vincula, ni al ingerir ni al re-vincular', async () => {
      const seen = Date.now() - 120_000;
      const passageId = await passageAt(street, seen + 5000 + 40_000);
      const result = await cross(seen);
      expect(result.readBy).toBe('none');
      await crossings.linkPassage(passageId);
      expect((await row(result.id)).passageId).toBeNull();
    });

    it('dos autos seguidos del mismo sentido: cada uno con su pasada, sin robo', async () => {
      const now = Date.now();
      const firstPassage = await passageAt(street, now - 100_000);
      const first = await cross(now - 60_000);
      const secondPassage = await passageAt(street, now - 40_000);
      const second = await cross(now - 20_000);
      expect(first.passageId).toBe(firstPassage);
      expect(second.passageId).toBe(secondPassage);
      expect((await row(first.id)).passageId).toBe(firstPassage);
    });

    it('con dos candidatas libres gana la anterior más reciente', async () => {
      const seen = Date.now() - 10_000;
      await passageAt(street, seen - 90_000);
      const recent = await passageAt(street, seen - 20_000);
      expect((await cross(seen)).passageId).toBe(recent);
    });

    it('re-vinculación tardía: la pasada se guarda después, con lectura 47 s anterior al cruce', async () => {
      const seen = Date.now() - 10_000;
      const early = await cross(seen);
      expect(early.passageId).toBeNull();
      const passageId = await passageAt(street, seen - 47_000);
      await crossings.linkPassage(passageId);
      // La ingesta de la lectura (con hora actual) ya pudo enlazarla.
      expect(await row(early.id)).toMatchObject({
        readBy: 'other_camera',
        passageId,
      });
    });

    it('al arrancar re-vincula los cruces contados sin pasada; idempotente y sin tocar anonimizados', async () => {
      const seen = Date.now() - 10_000;
      const pending = await cross(seen);
      const anonymized = await cross(seen, 'exit');
      await crossingsRepo.update(anonymized.id, { anonymizedAt: new Date() });
      // Pasadas que no dispararon el relink (como el histórico anterior a la ventana nueva).
      const spy = jest
        .spyOn(crossings, 'relinkPassage')
        .mockImplementation(() => undefined);
      const passageId = await passageAt(street, seen - 47_000);
      await passageAt(street, seen - 41_000, 'exit');
      spy.mockRestore();
      expect((await row(pending.id)).passageId).toBeNull();

      recount.onApplicationBootstrap();
      await recount.flush();
      expect(await row(pending.id)).toMatchObject({
        counted: true,
        readBy: 'other_camera',
        passageId,
      });
      expect((await row(anonymized.id)).passageId).toBeNull();

      recount.onApplicationBootstrap();
      await recount.flush();
      expect((await row(pending.id)).passageId).toBe(passageId);
    });
  });

  // --------------------------------------------------------------- ingesta
  describe('ingesta', () => {
    it('es idempotente: el mismo (cámara, vehicleUid, crossedAt) devuelve el mismo registro', async () => {
      const dto = crossingDto(gate);
      const first = await crossings.ingest(dto, orgId);
      const second = await crossings.ingest({ ...dto }, orgId);
      expect(second.id).toBe(first.id);
      expect(
        await crossingsRepo.count({ where: { organizationId: orgId } }),
      ).toBe(1);
    });

    it('reenvíos simultáneos tampoco duplican', async () => {
      const dto = crossingDto(gate);
      const results = await Promise.all(
        Array.from({ length: 4 }, () => crossings.ingest({ ...dto }, orgId)),
      );
      expect(new Set(results.map((r) => r.id)).size).toBe(1);
      expect(
        await crossingsRepo.count({ where: { organizationId: orgId } }),
      ).toBe(1);
    });

    it('una imagen inválida NO pierde el cruce: se guarda sin ella; la válida queda con clave', async () => {
      const result = await ingest(gate, {
        snapshot_jpeg_b64: 'esto-no-es-un-jpeg',
        full_frame_jpeg_b64: TINY_JPEG_B64,
      });
      const saved = await row(result.id);
      expect(saved.snapshotKey).toBeNull();
      expect(saved.frameKey).toMatch(
        /^org\/.+\/crossings\/\d{4}\/\d{2}\/\d{2}\/.+-frame\.jpg$/,
      );
      expect(media.storeImage).toHaveBeenCalledTimes(1);
    });

    it('si R2 y la cola rechazan la imagen, el cruce se guarda sin clave', async () => {
      media.storeImage.mockResolvedValue('dropped');
      const result = await ingest(gate, { snapshot_jpeg_b64: TINY_JPEG_B64 });
      expect((await row(result.id)).snapshotKey).toBeNull();
    });

    it('cámara de otro condominio o inexistente: 403 y nada se guarda', async () => {
      const foreign = makeCamera(
        'Ajena',
        'ajena',
        { directionLine: LINE, countsTraffic: true },
        otherOrgId,
      );
      await expect(
        crossings.ingest(crossingDto(foreign), orgId),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        crossings.ingest(
          { ...crossingDto(gate), cameraId: 'no-existe' },
          orgId,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(await crossingsRepo.count()).toBe(0);
    });

    it('instantes no creíbles: 400', async () => {
      await expect(
        ingest(gate, { crossedAt: Date.now() + 10 * 60_000 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        ingest(gate, { crossedAt: Date.now() - 3 * 24 * 3_600_000 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        ingest(gate, { crossedAt: Date.now() - 1000, firstSeenAt: Date.now() }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('la patente se normaliza y una vacía se ignora', async () => {
      const ok = await ingest(gate, { plate: ' ab-cd 12 ' });
      expect((await row(ok.id)).plate).toBe('ABCD12');
      const blank = await ingest(gate, { plate: '--' });
      expect((await row(blank.id)).plate).toBeNull();
    });
  });

  // --------------------------------------------------------------- lectura
  describe('lectura (trazabilidad)', () => {
    const ctx = (organizationId: string | null): TenantContext => ({
      organizationId,
      isSuperAdmin: false,
    });

    it('lista del más nuevo al más viejo, sin patente ni claves, con filtros y paginación', async () => {
      const base = Date.now() - 60_000;
      await readPlate(street, newPlate());
      const linked = await ingest(gate, {
        crossedAt: base + 50_000,
        snapshot_jpeg_b64: TINY_JPEG_B64,
      });
      const unread = await ingest(gate, {
        crossedAt: base + 10_000,
        direction: 'exit',
      });
      const diagnostic = await ingest(street, { crossedAt: base + 20_000 });

      const all = await crossings.findPage({}, ctx(orgId), null);
      expect(all.total).toBe(3);
      expect(all.items.map((i) => i.id)).toEqual([
        linked.id,
        diagnostic.id,
        unread.id,
      ]);
      for (const item of all.items) {
        expect(Object.keys(item).sort()).toEqual([
          'cameraId',
          'cameraName',
          'counted',
          'crossedAt',
          'direction',
          'firstSeenAt',
          'hasFrame',
          'hasSnapshot',
          'id',
          'passageId',
          'readBy',
          'wokeAt',
        ]);
      }
      expect(all.items[0]).toMatchObject({
        cameraName: 'Portón HD',
        hasSnapshot: true,
        hasFrame: false,
        readBy: 'other_camera',
      });

      expect(
        (
          await crossings.findPage({ readBy: 'none' }, ctx(orgId), null)
        ).items.map((i) => i.id),
      ).toEqual([diagnostic.id, unread.id]);
      expect(
        (
          await crossings.findPage(
            { readBy: 'none', counted: true },
            ctx(orgId),
            null,
          )
        ).items.map((i) => i.id),
      ).toEqual([unread.id]);
      expect(
        (await crossings.findPage({ cameraId: street.id }, ctx(orgId), null))
          .total,
      ).toBe(1);
      expect(
        (
          await crossings.findPage({ limit: 1, offset: 1 }, ctx(orgId), null)
        ).items.map((i) => i.id),
      ).toEqual([diagnostic.id]);
      const windowed = await crossings.findPage(
        {
          from: new Date(base + 15_000).toISOString(),
          to: new Date(base + 25_000).toISOString(),
        },
        ctx(orgId),
        null,
      );
      expect(windowed.items.map((i) => i.id)).toEqual([diagnostic.id]);
    });

    it('exportación: mismos filtros, alcance e ítem que la lista, sin paginar ni patente', async () => {
      const linkedPlate = newPlate();
      await readPlate(street, linkedPlate);
      await ingest(gate, { plate: linkedPlate, crossedAt: Date.now() - 5000 });
      const unread = await ingest(gate, {
        crossedAt: Date.now() - 3_600_000,
        direction: 'exit',
      });
      await ingest(street);
      const all = await crossings.exportItems({}, ctx(orgId), null);
      expect(all.items).toHaveLength(3);
      const page = await crossings.findPage({}, ctx(orgId), null);
      expect(all.items).toEqual(page.items);
      expect(Object.keys(all)).toEqual(['items']);
      expect(JSON.stringify(all)).not.toMatch(
        /plate"|snapshotKey|frameKey|organizationId/,
      );
      expect(
        (
          await crossings.exportItems(
            { readBy: 'none', counted: true },
            ctx(orgId),
            null,
          )
        ).items.map((i) => i.id),
      ).toEqual([unread.id]);
      expect(
        (await crossings.exportItems({ limit: 1 }, ctx(orgId), null)).items,
      ).toHaveLength(3); // sin paginar
      expect(await crossings.exportItems({}, ctx(otherOrgId), null)).toEqual({
        items: [],
      });
      expect(
        await crossings.exportItems({}, ctx(orgId), {
          userId: randomUUID(),
          familyId: null,
        }),
      ).toEqual({ items: [] });
    });

    it('acotado al condominio y vacío para quien solo ve sus patentes (alcance de familia)', async () => {
      await ingest(gate);
      expect((await crossings.findPage({}, ctx(otherOrgId), null)).total).toBe(
        0,
      );
      expect((await crossings.findPage({}, ctx(null), null)).total).toBe(0);
      expect(
        await crossings.findPage({}, ctx(orgId), {
          userId: randomUUID(),
          familyId: randomUUID(),
        }),
      ).toEqual({ items: [], total: 0 });
      expect(
        (
          await crossings.findPage(
            {},
            { organizationId: null, isSuperAdmin: true },
            null,
          )
        ).total,
      ).toBeGreaterThanOrEqual(1);
    });

    it('imágenes: mismo alcance; ajeno, anonimizado, sin imagen o con alcance de familia = null', async () => {
      const result = await ingest(gate, { snapshot_jpeg_b64: TINY_JPEG_B64 });
      media.readImage.mockResolvedValue({
        stream: null,
        contentType: 'image/jpeg',
        contentLength: 1,
      });
      expect(
        await crossings.findImage(result.id, 'snapshot', ctx(orgId), null),
      ).not.toBeNull();
      expect(
        await crossings.findImage(result.id, 'frame', ctx(orgId), null),
      ).toBeNull(); // sin cuadro
      expect(
        await crossings.findImage(result.id, 'snapshot', ctx(otherOrgId), null),
      ).toBeNull();
      expect(
        await crossings.findImage(result.id, 'snapshot', ctx(orgId), {
          userId: randomUUID(),
          familyId: null,
        }),
      ).toBeNull();
      await dataSource.query(
        `UPDATE "vehicle_crossings" SET "anonymizedAt" = now() WHERE "id" = $1`,
        [result.id],
      );
      expect(
        await crossings.findImage(result.id, 'snapshot', ctx(orgId), null),
      ).toBeNull();
    });
  });

  // ------------------------------------------- tiempos de apertura automática
  describe('tiempos de la apertura automática (openConfirmedAt)', () => {
    it('guarda los instantes en el intento, la orden y la confirmación (relay_pulsed) solo la primera vez', async () => {
      const emitted = Date.now() - 100;
      // Lo que manda el worker: detectionTimestamp = emisión y meta.timing (el DTO ya lo validó).
      const plate = newPlate();
      const created = await detections.createDetection(
        {
          cameraId: access.mountPath,
          plate,
          detectionTimestamp: emitted,
          meta: {
            direction: 'entry',
            direction_source: 'line',
            timing: {
              firstSeenAt: emitted - 4000,
              wokeAt: emitted - 4500,
              firstPlateReadAt: emitted - 2500,
              crossedAt: emitted - 500,
            },
          },
        },
        orgId,
      );
      await detections.flushImageUploads();
      const attemptId = (created as { attempt: { id: string } }).attempt.id;
      const attempt = await attemptsRepo.findOneByOrFail({ id: attemptId });
      expect(attempt.decision).toBe('Permitido');
      expect(attempt.vehicleFirstSeenAt?.getTime()).toBe(emitted - 4000);
      expect(attempt.wokeAt?.getTime()).toBe(emitted - 4500);
      expect(attempt.firstPlateReadAt?.getTime()).toBe(emitted - 2500);
      expect(attempt.crossedAt?.getTime()).toBe(emitted - 500);
      expect(attempt.emittedAt?.getTime()).toBe(emitted);
      expect(attempt.decidedAt).not.toBeNull();
      expect(attempt.decidedAt!.getTime()).toBeGreaterThanOrEqual(emitted);
      expect(attempt.openOrderedAt).not.toBeNull();
      expect(attempt.openOrderedAt!.getTime()).toBeGreaterThanOrEqual(
        attempt.decidedAt!.getTime(),
      );
      expect(attempt.openConfirmedAt).toBeNull();
      expect(attempt.responseTimeMs).toBeGreaterThan(0); // la métrica antigua sigue

      // El hub confirma (relay_pulsed) con el commandId de la orden.
      const commandId = (
        sendDoorOpen.mock.calls[sendDoorOpen.mock.calls.length - 1] as [
          unknown,
          { commandId: string },
        ]
      )[1].commandId;
      expect(confirmListener).not.toBeNull();
      const confirmedAt = Date.now() + 250;
      confirmListener!({
        commandId,
        hubId: 'hub',
        organizationId: orgId,
        accessType: 'vehicular',
        confirmedAt,
      });
      await openConfirmations.flush();
      const confirmed = await attemptsRepo.findOneByOrFail({ id: attemptId });
      expect(confirmed.openConfirmedAt?.getTime()).toBe(confirmedAt);

      // Una segunda confirmación (otro módulo) no pisa la primera; una orden ajena no toca nada.
      confirmListener!({
        commandId,
        hubId: 'hub-2',
        organizationId: orgId,
        accessType: 'vehicular',
        confirmedAt: confirmedAt + 5000,
      });
      confirmListener!({
        commandId: randomUUID(),
        hubId: 'hub',
        organizationId: orgId,
        accessType: 'vehicular',
        confirmedAt: 1,
      });
      await openConfirmations.flush();
      expect(
        (
          await attemptsRepo.findOneByOrFail({ id: attemptId })
        ).openConfirmedAt?.getTime(),
      ).toBe(confirmedAt);
    });

    it('promoción Registrado -> Permitido: el intento promovido conserva el timing y entra a gateResponse', async () => {
      const plate = newPlate();
      await detections.createDetection(
        {
          cameraId: street.mountPath,
          plate,
          meta: { direction: 'entry', direction_source: 'line' },
        },
        orgId,
      );
      const emitted = Date.now() - 100;
      const created = await detections.createDetection(
        {
          cameraId: access.mountPath,
          plate,
          detectionTimestamp: emitted,
          meta: {
            direction: 'entry',
            direction_source: 'line',
            timing: {
              firstSeenAt: emitted - 4000,
              firstPlateReadAt: emitted - 2500,
              crossedAt: emitted - 500,
            },
          },
        },
        orgId,
      );
      await detections.flushImageUploads();
      const attemptId = (created as { attempt: { id: string } }).attempt.id;
      expect(
        await attemptsRepo.count({ where: { organizationId: orgId } }),
      ).toBe(1);
      const promoted = await attemptsRepo.findOneByOrFail({ id: attemptId });
      expect(promoted.decision).toBe('Permitido');
      expect(promoted.vehicleFirstSeenAt?.getTime()).toBe(emitted - 4000);
      expect(promoted.firstPlateReadAt?.getTime()).toBe(emitted - 2500);
      expect(promoted.crossedAt?.getTime()).toBe(emitted - 500);
      expect(promoted.emittedAt?.getTime()).toBe(emitted);
      expect(promoted.decidedAt).not.toBeNull();
      expect(promoted.openOrderedAt).not.toBeNull();

      const commandId = (
        sendDoorOpen.mock.calls[sendDoorOpen.mock.calls.length - 1] as [
          unknown,
          { commandId: string },
        ]
      )[1].commandId;
      confirmListener!({
        commandId,
        hubId: 'hub',
        organizationId: orgId,
        accessType: 'vehicular',
        confirmedAt: Date.now() + 200,
      });
      await openConfirmations.flush();
      const data = await new LprMetrics(
        attemptsRepo,
        crossingsRepo,
        camerasRepo(),
        parseMetricsDaytimeBand(undefined, undefined),
      ).gateResponse(
        new Date(Date.now() - 3_600_000),
        new Date(Date.now() + 3_600_000),
        {
          organizationId: orgId,
          isSuperAdmin: false,
        },
      );
      expect(data).toMatchObject({ n: 1, excluded: 0 });
    });

    it('un timing inválido (no monótono) no rechaza la lectura: el intento queda sin timing', async () => {
      const emitted = Date.now() - 100;
      const created = await detections.createDetection(
        {
          cameraId: access.mountPath,
          plate: newPlate(),
          detectionTimestamp: emitted,
          meta: {
            direction: 'entry',
            direction_source: 'line',
            timing: {
              firstSeenAt: emitted - 500,
              firstPlateReadAt: emitted - 4000,
            },
          },
        },
        orgId,
      );
      await detections.flushImageUploads();
      const attempt = await attemptsRepo.findOneByOrFail({
        id: (created as { attempt: { id: string } }).attempt.id,
      });
      expect(attempt.decision).toBe('Permitido');
      expect(attempt.vehicleFirstSeenAt).toBeNull();
      expect(attempt.decidedAt).not.toBeNull();
    });
  });

  // ---------------------------------------- choque con el índice único (M5)
  describe('vinculación: choque con el índice único', () => {
    const uniqueViolation = () =>
      Object.assign(new Error('duplicate key'), { code: '23505' });

    it('reintenta UNA vez y enlaza con la candidata siguiente', async () => {
      await readPlate(street, newPlate());
      const spy = jest
        .spyOn(dataSource, 'transaction')
        .mockRejectedValueOnce(uniqueViolation());
      const result = await ingest(gate);
      spy.mockRestore();
      expect(result.passageId).not.toBeNull();
      expect(result.readBy).toBe('other_camera');
    });

    it('si vuelve a chocar queda pendiente: sin error y se enlaza luego', async () => {
      await readPlate(street, newPlate());
      const spy = jest
        .spyOn(dataSource, 'transaction')
        .mockRejectedValueOnce(uniqueViolation())
        .mockRejectedValueOnce(uniqueViolation());
      const result = await ingest(gate);
      spy.mockRestore();
      expect(result).toMatchObject({ readBy: 'none', passageId: null });
      await readPlate(street, newPlate()); // otra pasada: el relink lo toma
      await crossings.flush();
      expect((await row(result.id)).passageId).not.toBeNull();
    });

    it('un error que no es de unicidad se propaga como antes', async () => {
      const created = await ingest(gate);
      const spy = jest
        .spyOn(dataSource, 'transaction')
        .mockRejectedValueOnce(new Error('caída'));
      await expect(
        crossings.linkCrossing(
          await row(created.id),
          gate as unknown as Camera,
        ),
      ).rejects.toThrow('caída');
      spy.mockRestore();
    });
  });

  // -------------------------------------------------------------- métricas
  describe('métricas LPR con datos sembrados', () => {
    const ctxA: TenantContext = {
      get organizationId() {
        return orgId;
      },
      isSuperAdmin: false,
    };
    const band = parseMetricsDaytimeBand(undefined, undefined);
    // Diciembre en Chile = UTC-3 (horario de verano): 12:00 local = 15:00Z; 23:00 local = 02:00Z del día siguiente.
    const day = (d: number, hh: number, mm = 0) =>
      new Date(Date.UTC(2026, 11, d, hh + 3, mm));
    const FROM = new Date('2026-12-07T03:00:00Z'); // 7 dic 00:00 Chile
    const TO = new Date('2026-12-10T02:59:59Z'); // 9 dic 23:59 Chile

    const seedCrossing = async (
      camera: FakeCamera,
      at: Date,
      readBy: 'self' | 'other_camera' | 'none',
      over: {
        counted?: boolean;
        passageId?: string | null;
        organizationId?: string;
        direction?: string;
      } = {},
    ): Promise<string> => {
      const [created] = await dataSource.query<Array<{ id: string }>>(
        `INSERT INTO "vehicle_crossings" ("organizationId","cameraId","vehicleUid","direction","crossedAt","firstSeenAt","readBy","counted","passageId")
         VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8) RETURNING "id"`,
        [
          over.organizationId ?? orgId,
          camera.id,
          uid++,
          over.direction ?? 'entry',
          at,
          readBy,
          over.counted ?? true,
          over.passageId ?? null,
        ],
      );
      return created.id;
    };

    const seedPassageRead = async (camera: FakeCamera): Promise<string> => {
      const result = await readPlate(camera, newPlate());
      return (result as { passage: { id: string } }).passage.id;
    };

    const metrics = () =>
      new LprMetrics(attemptsRepo, crossingsRepo, camerasRepo(), band);

    it('lectura de patentes: totales, diurno vs nocturno, por día, heatmap de 168 y por cámara lectora', async () => {
      const passageByStreet = await seedPassageRead(street);
      // Día 8, diurno (07:00-20:00): 10 cruces del portón, 8 leídos (6 self, 2 other_camera) -> 80 %.
      for (let i = 0; i < 6; i++)
        await seedCrossing(gate, day(8, 9, i), 'self');
      await seedCrossing(gate, day(8, 12), 'other_camera', {
        passageId: passageByStreet,
      });
      await seedCrossing(gate, day(8, 13), 'other_camera', { passageId: null });
      await seedCrossing(gate, day(8, 14), 'none');
      await seedCrossing(gate, day(8, 15), 'none');
      // Borde de la franja: 07:00 entra (diurno), 20:00 NO (nocturno), 06:59 nocturno.
      await seedCrossing(gate, day(9, 7, 0), 'none'); // diurno
      await seedCrossing(gate, day(9, 20, 0), 'self'); // nocturno
      await seedCrossing(gate, day(9, 6, 59), 'none'); // nocturno
      // Nocturno el día 8: 22:00 y 23:30.
      await seedCrossing(gate, day(8, 22), 'self');
      await seedCrossing(gate, day(8, 23, 30), 'none');
      // Que NO cuenta: cámara de la calle (counted=false), otro condominio y fuera del rango.
      await seedCrossing(street, day(8, 10), 'none', { counted: false });
      await seedCrossing(gate, day(8, 10), 'none', {
        organizationId: otherOrgId,
      });
      await seedCrossing(gate, day(12, 10), 'none');

      const data = await metrics().plateReadRate(FROM, TO, ctxA);

      expect(data.targetRate).toBe(80);
      expect(data.band).toMatchObject({
        start: '07:00',
        end: '20:00',
        startMinutes: 420,
        endMinutes: 1200,
        timezone: 'America/Santiago',
      });
      expect(data.countingCameras.map((c) => c.name)).toEqual([
        'Acceso',
        'Portón HD',
      ]);
      // Total contado: 10 (día 8 diurno) + 2 (noche del 8) + 3 (día 9) = 15; leídos: 8 + 1 + 1 = 10.
      expect(data.totals).toMatchObject({
        crossings: 15,
        read: 10,
        unread: 5,
        readRate: 66.7,
        bySelf: 8,
        byOtherCamera: 2,
      });
      expect(data.totals.read).toBe(
        data.totals.bySelf + data.totals.byOtherCamera,
      );
      expect(data.daytime).toMatchObject({
        crossings: 11,
        read: 8,
        unread: 3,
        readRate: 72.7,
        meetsTarget: false,
      });
      expect(data.nighttime).toMatchObject({
        crossings: 4,
        read: 2,
        unread: 2,
        readRate: 50,
      });
      expect(data.daytime.crossings + data.nighttime.crossings).toBe(
        data.totals.crossings,
      );

      expect(data.daily.map((d) => d.date)).toEqual([
        '2026-12-07',
        '2026-12-08',
        '2026-12-09',
      ]);
      const d8 = data.daily[1];
      expect(d8).toMatchObject({
        crossings: 12,
        read: 9,
        daytimeCrossings: 10,
        daytimeRead: 8,
        daytimeReadRate: 80,
      });
      expect(data.daily[0]).toMatchObject({
        crossings: 0,
        readRate: null,
        daytimeReadRate: null,
      });

      expect(data.hourly).toHaveLength(168);
      expect(data.hourly[0]).toMatchObject({ weekday: 1, hour: 0 });
      // 8 dic 2026 es martes (ISO 2); 09:00 = 6 cruces, 6 leídos.
      expect(
        data.hourly.find((c) => c.weekday === 2 && c.hour === 9),
      ).toMatchObject({ crossings: 6, read: 6 });
      expect(data.hourly.reduce((sum, c) => sum + c.crossings, 0)).toBe(15);

      // Cámara lectora: los 'self' son del portón; el 'other_camera' enlazado a una pasada de la calle es de la calle;
      // el 'other_camera' sin pasada no se puede atribuir y no aparece.
      expect(data.byReadingCamera).toEqual([
        { id: gate.id, name: 'Portón HD', read: 8 },
        { id: street.id, name: 'Calle', read: 1 },
      ]);
    });

    it('sin datos: ceros y tasas null, nunca NaN', async () => {
      const data = await metrics().plateReadRate(FROM, TO, ctxA);
      expect(data.totals).toMatchObject({
        crossings: 0,
        read: 0,
        readRate: null,
      });
      expect(data.daytime).toMatchObject({ readRate: null, meetsTarget: null });
      expect(data.byReadingCamera).toEqual([]);
      expect(data.hourly).toHaveLength(168);
    });

    it('la franja diurna sale del entorno (METRICS_DAYTIME_*)', async () => {
      await seedCrossing(gate, day(8, 6, 30), 'self');
      await seedCrossing(gate, day(8, 12), 'none');
      const early = new LprMetrics(
        attemptsRepo,
        crossingsRepo,
        camerasRepo(),
        parseMetricsDaytimeBand('06:00', '10:00'),
      );
      const data = await early.plateReadRate(FROM, TO, ctxA);
      expect(data.band).toMatchObject({ start: '06:00', end: '10:00' });
      expect(data.daytime).toMatchObject({
        crossings: 1,
        read: 1,
        readRate: 100,
        meetsTarget: true,
      });
      expect(data.nighttime.crossings).toBe(1);
    });

    it('acotado al condominio (super-admin ve todos)', async () => {
      await seedCrossing(gate, day(8, 10), 'self', {
        organizationId: otherOrgId,
      });
      expect(
        (
          await metrics().plateReadRate(FROM, TO, {
            organizationId: otherOrgId,
            isSuperAdmin: false,
          })
        ).totals.crossings,
      ).toBe(1);
      expect(
        (await metrics().plateReadRate(FROM, TO, ctxA)).totals.crossings,
      ).toBe(0);
      expect(
        (
          await metrics().plateReadRate(FROM, TO, {
            organizationId: null,
            isSuperAdmin: false,
          })
        ).totals.crossings,
      ).toBe(0);
    });

    /** Aperturas automáticas sembradas con la cadena completa; los tramos en ms van como arreglo. */
    const seedOpening = async (
      confirmedAt: Date,
      stages: [number, number, number, number, number],
      over: {
        respondedAt?: Date | null;
        decision?: string;
        organizationId?: string;
        breakChain?: boolean;
        skipTiming?: boolean;
        /** ms antes de la confirmación en que cruzó la línea; sin él, sin cruce. */
        crossedBefore?: number;
      } = {},
    ): Promise<string> => {
      const [first, emit, decide, order, confirm] = stages;
      const t = (offset: number) => new Date(confirmedAt.getTime() - offset);
      const confirmedMinus = {
        order: confirm,
        decision: confirm + order,
        emitted: confirm + order + decide,
        firstRead: confirm + order + decide + emit,
        seen: confirm + order + decide + emit + first,
      };
      const detection = await detectionsRepo.save(
        detectionsRepo.create({
          organizationId: over.organizationId ?? orgId,
          cameraId: gate.mountPath,
          plate: newPlate(),
          detectionTimestamp: t(confirmedMinus.emitted).getTime(),
        }),
      );
      const attempt = await attemptsRepo.save(
        attemptsRepo.create({
          organizationId: over.organizationId ?? orgId,
          detection,
          decision: over.decision ?? 'Permitido',
          reason: 'x',
          method: 'Patente - Entrada',
          respondedAt: over.respondedAt ?? null,
          responseTimeMs: 100,
          vehicleFirstSeenAt: over.skipTiming ? null : t(confirmedMinus.seen),
          firstPlateReadAt: over.skipTiming
            ? null
            : t(
                over.breakChain
                  ? confirmedMinus.seen + 1000
                  : confirmedMinus.firstRead,
              ),
          crossedAt:
            over.crossedBefore === undefined ? null : t(over.crossedBefore),
          emittedAt: over.skipTiming ? null : t(confirmedMinus.emitted),
          decidedAt: over.skipTiming ? null : t(confirmedMinus.decision),
          openOrderedAt: over.skipTiming ? null : t(confirmedMinus.order),
          openConfirmedAt: confirmedAt,
        }),
      );
      return attempt.id;
    };

    it('respuesta de apertura: mediana, p95, % en meta y desglose por tramos (solo aperturas automáticas completas)', async () => {
      // 20 aperturas: el total = suma de tramos. Tramos base [1000, 1200, 400, 20, 400] = 3020 ms,
      // y la última (la 20) es lenta: [3000, 1500, 500, 30, 500] = 5530 ms (fuera de la meta de 5000).
      for (let i = 0; i < 19; i++) {
        await seedOpening(day(8, 10, i), [1000 + i * 10, 1200, 400, 20, 400]);
      }
      await seedOpening(day(8, 11), [3000, 1500, 500, 30, 500]);
      // No cuentan en n (pero sí en `excluded` las automáticas sin cadena): aprobada por el conserje,
      // cadena no monótona, sin timing, denegada, otro condominio y fuera del rango.
      await seedOpening(day(8, 12), [1000, 1000, 1000, 10, 400], {
        respondedAt: new Date(),
      });
      await seedOpening(day(8, 12, 5), [1000, 1000, 1000, 10, 400], {
        breakChain: true,
      });
      await seedOpening(day(8, 12, 6), [1000, 1000, 1000, 10, 400], {
        skipTiming: true,
      });
      await seedOpening(day(8, 12, 7), [1000, 1000, 1000, 10, 400], {
        decision: 'Denegado',
      });
      await seedOpening(day(8, 12, 8), [1000, 1000, 1000, 10, 400], {
        organizationId: otherOrgId,
      });
      await seedOpening(day(12, 10), [1000, 1000, 1000, 10, 400]);

      const data = await metrics().gateResponse(FROM, TO, ctxA);

      expect(data.n).toBe(20);
      expect(data.excluded).toBe(2); // cadena no monótona + sin timing
      expect(data.targetMs).toBe(5000);
      expect(data.withinTarget).toBe(19);
      expect(data.withinTargetPct).toBe(95);
      // Totales: 19 valores de 3020 + 10 i ... (1000+10i)+1200+400+20+400 = 3020 + 10 i, i = 0..18, y 5530.
      // Mediana de 20 = promedio de los valores 10º y 11º (ordenados): 3110 y 3120 -> 3115.
      expect(data.medianMs).toBe(3115);
      // p95 de 20 valores (PERCENTILE_CONT 0.95): posición 0.95*19 = 18.05 entre el 19º (3200) y el 20º (5530).
      expect(
        Math.abs((data.p95Ms ?? 0) - (3200 + 0.05 * (5530 - 3200))),
      ).toBeLessThanOrEqual(1);
      const total = data.total;
      expect(total).toMatchObject({
        key: 'appear_to_confirm',
        medianMs: data.medianMs,
        p95Ms: data.p95Ms,
        averageMs: data.averageMs,
      });
      expect(data.stages.map((s) => s.key)).toEqual([
        'appear_to_first_read',
        'first_read_to_emit',
        'emit_to_decision',
        'decision_to_order',
        'order_to_confirm',
      ]);
      const stage = (key: string) => data.stages.find((s) => s.key === key)!;
      expect(stage('first_read_to_emit')).toMatchObject({ medianMs: 1200 });
      expect(stage('emit_to_decision')).toMatchObject({ medianMs: 400 });
      expect(stage('decision_to_order')).toMatchObject({ medianMs: 20 });
      expect(stage('order_to_confirm')).toMatchObject({ medianMs: 400 });
      // appear_to_first_read: 1000..1180 en pasos de 10 (19 valores) y 3000: mediana entre el 10º (1090) y el 11º (1100) = 1095.
      expect(stage('appear_to_first_read').medianMs).toBe(1095);
      // Los promedios de los tramos SÍ suman al promedio del total.
      const sumOfAverages = data.stages.reduce(
        (sum, s) => sum + (s.averageMs ?? 0),
        0,
      );
      expect(
        Math.abs(sumOfAverages - (data.averageMs ?? 0)),
      ).toBeLessThanOrEqual(3);
    });

    it('respuesta de apertura sin datos: n = 0 y todo null', async () => {
      const data = await metrics().gateResponse(FROM, TO, ctxA);
      expect(data).toMatchObject({
        n: 0,
        medianMs: null,
        p95Ms: null,
        withinTargetPct: null,
        excluded: 0,
      });
      expect(data.stages).toHaveLength(5);
      expect(data.stages.every((s) => s.medianMs === null)).toBe(true);
    });

    // Base [1000, 1000, 400, 20, 400]: total 2820, emitida 820 ms y vista 2820 ms antes de confirmar.
    const BASE: [number, number, number, number, number] = [
      1000, 1000, 400, 20, 400,
    ];

    it('día/noche: 07:00 y 19:59 son diurnos; 06:59 y 20:00 nocturnos', async () => {
      await seedOpening(day(8, 6, 59), BASE, { crossedBefore: 900 });
      await seedOpening(day(8, 7, 0), BASE, { crossedBefore: 1000 });
      await seedOpening(day(8, 19, 59), BASE, { crossedBefore: 1200 });
      await seedOpening(day(8, 20, 0), [6000, 1000, 400, 20, 400], {
        crossedBefore: 6000,
      });

      const data = await metrics().gateResponse(FROM, TO, ctxA);

      expect(data.n).toBe(4);
      expect(data.daytime).toEqual({
        n: 2,
        medianMs: 2820,
        withinTarget: 2,
        withinTargetPct: 100,
      });
      expect(data.nighttime).toEqual({
        n: 2,
        medianMs: 5320, // (2820 + 7820) / 2
        withinTarget: 1,
        withinTargetPct: 50,
      });
      expect(data.sinceCrossing).toMatchObject({
        n: 4,
        medianMs: 1100,
        averageMs: 2275,
        withinTarget: 3,
        withinTargetPct: 75,
        withoutCrossing: 0,
        daytime: { n: 2, medianMs: 1100, withinTarget: 2 },
        nighttime: { n: 2, medianMs: 3450, withinTarget: 1 },
      });
    });

    it('sin cruce o con el cruce fuera de orden: entra a n pero no a sinceCrossing; exportación con nulls', async () => {
      const valid = await seedOpening(day(8, 10), BASE, {
        crossedBefore: 1500,
      });
      const none = await seedOpening(day(8, 10, 1), BASE);
      // Antes de aparecer (> 2820) y después de la emisión (< 820).
      const early = await seedOpening(day(8, 10, 2), BASE, {
        crossedBefore: 3000,
      });
      const late = await seedOpening(day(8, 10, 3), BASE, {
        crossedBefore: 500,
      });

      const data = await metrics().gateResponse(FROM, TO, ctxA);
      expect(data.n).toBe(4);
      expect(data.medianMs).toBe(2820);
      expect(data.sinceCrossing).toMatchObject({
        n: 1,
        medianMs: 1500,
        p95Ms: 1500,
        withoutCrossing: 3,
        nighttime: { n: 0, medianMs: null, withinTargetPct: null },
      });

      const { rows } = await metrics().gateResponseExport(FROM, TO, ctxA);
      const byId = new Map(rows.map((r) => [r.attemptId, r]));
      expect(byId.get(valid)).toMatchObject({
        crossedAt: new Date(day(8, 10).getTime() - 1500).toISOString(),
        crossingToConfirmMs: 1500,
        withinTargetSinceCrossing: true,
      });
      for (const id of [none, early, late]) {
        expect(byId.get(id)).toMatchObject({
          crossedAt: null,
          crossingToConfirmMs: null,
          withinTargetSinceCrossing: null,
        });
      }
    });

    it('overview: las dos secciones nuevas conviven con las demás y una falla no tumba al resto', async () => {
      await seedCrossing(gate, day(8, 10), 'self');
      await seedOpening(day(8, 11), [1000, 1000, 400, 20, 400]);
      const service = new DashboardMetricsService(
        attemptsRepo,
        dataSource.getRepository(PedestrianPassage),
        dataSource.getRepository(AnomalyEvent),
        dataSource.getRepository(Visit),
        camerasRepo(),
        crossingsRepo,
        noConfig,
      );
      const overview = await service.getOverview(
        FROM.toISOString(),
        TO.toISOString(),
        ctxA,
      );
      expect(overview.plateReadRate).toMatchObject({ ok: true });
      expect(overview.gateResponse).toMatchObject({ ok: true });
      expect(overview.response.ok).toBe(true); // la antigua sigue
      expect(overview.daily.ok).toBe(true);
      if (overview.plateReadRate.ok)
        expect(overview.plateReadRate.data.totals.crossings).toBe(1);
      if (overview.gateResponse.ok)
        expect(overview.gateResponse.data.n).toBe(1);

      const withoutCrossings = new DashboardMetricsService(
        attemptsRepo,
        dataSource.getRepository(PedestrianPassage),
        dataSource.getRepository(AnomalyEvent),
        dataSource.getRepository(Visit),
        camerasRepo(),
      );
      const degraded = await withoutCrossings.getOverview(
        FROM.toISOString(),
        TO.toISOString(),
        ctxA,
      );
      expect(degraded.plateReadRate).toEqual({ ok: false });
      expect(degraded.gateResponse).toEqual({ ok: false });
      expect(degraded.daily.ok).toBe(true);
    });

    it('exportaciones: filas con lo mismo que las secciones, patente enmascarada y sin patente en los cruces', async () => {
      const passage = await seedPassageRead(street);
      await seedCrossing(gate, day(8, 10), 'other_camera', {
        passageId: passage,
      });
      await seedCrossing(gate, day(8, 11), 'none');
      const id = await seedOpening(day(8, 12), [1000, 1000, 400, 20, 400]);
      const service = new DashboardMetricsService(
        attemptsRepo,
        dataSource.getRepository(PedestrianPassage),
        dataSource.getRepository(AnomalyEvent),
        dataSource.getRepository(Visit),
        camerasRepo(),
        crossingsRepo,
        noConfig,
      );
      const plateExport = await service.getPlateReadExport(
        FROM.toISOString(),
        TO.toISOString(),
        ctxA,
      );
      expect(plateExport.total).toBe(2);
      expect(plateExport.truncated).toBe(false);
      expect(plateExport.rows[0]).toMatchObject({
        readBy: 'none',
        cameraName: 'Portón HD',
        readingCameraId: null,
        daytime: true,
      });
      expect(plateExport.rows[1]).toMatchObject({
        readBy: 'other_camera',
        readingCameraName: 'Calle',
      });
      expect(JSON.stringify(plateExport)).not.toMatch(/plate"/i);
      const gateExport = await service.getGateResponseExport(
        FROM.toISOString(),
        TO.toISOString(),
        ctxA,
      );
      expect(gateExport.rows).toHaveLength(1);
      expect(gateExport.rows[0]).toMatchObject({
        attemptId: id,
        totalMs: 2820,
        appearToFirstReadMs: 1000,
        firstReadToEmitMs: 1000,
        emitToDecisionMs: 400,
        decisionToOrderMs: 20,
        orderToConfirmMs: 400,
        withinTarget: true,
      });
      // Sin patente en ninguna forma (ni enmascarada).
      expect(JSON.stringify(gateExport)).not.toMatch(/plate/i);
    });
  });

  // -------------------------------------------------- retención y supresión
  describe('retención y supresión (igual que plate_detections)', () => {
    const seedOld = async (
      daysAgo: number,
      plate: string | null,
      keys = true,
    ): Promise<string> => {
      const at = new Date(Date.now() - daysAgo * 24 * 3600_000);
      const [created] = await dataSource.query<Array<{ id: string }>>(
        `INSERT INTO "vehicle_crossings" ("organizationId","cameraId","vehicleUid","direction","crossedAt","firstSeenAt","plate","readBy","counted","snapshotKey","frameKey")
         VALUES ($1,$2,$3,'entry',$4,$4,$5,$6,true,$7,$8) RETURNING "id"`,
        [
          orgId,
          gate.id,
          uid++,
          at,
          plate,
          plate ? 'self' : 'none',
          keys
            ? `org/${orgId}/crossings/2026/01/01/${randomUUID()}-vehicle.jpg`
            : null,
          keys
            ? `org/${orgId}/crossings/2026/01/01/${randomUUID()}-frame.jpg`
            : null,
        ],
      );
      return created.id;
    };
    const sweepOf = (category: string) =>
      SET_BASED_SWEEPS.find((s) => s.category === category)!;
    const execute = (sql: string, params: readonly unknown[]) =>
      dataSource.query(sql, [...params]);

    it('imágenes: vencidas a RETENTION_IMAGES_DAYS (borra los objetos y vacía las claves); las recientes no', async () => {
      const oldId = await seedOld(40, null);
      const freshId = await seedOld(2, null);
      const sweep = sweepOf('vehicleCrossingImages');
      const batch = mediaBatchStatement(sweep, 30, 100, []);
      const found = (await execute(batch.sql, batch.params)) as Array<{
        id: string;
        mediaKey: string | null;
        extraKey0: string | null;
      }>;
      expect(found.map((r) => r.id)).toEqual([oldId]);
      const apply = mediaApplyStatement(
        sweep,
        found.map((r) => ({
          id: r.id,
          mediaKey: r.mediaKey,
          extraKeys: [r.extraKey0],
        })),
      );
      await execute(apply.sql, apply.params);
      expect(await row(oldId)).toMatchObject({
        snapshotKey: null,
        frameKey: null,
      });
      expect((await row(freshId)).snapshotKey).not.toBeNull();
    });

    it('anonimización: la patente se enmascara a RETENTION_ACCESS_LOG_DAYS y la fila se conserva (cuenta en las métricas)', async () => {
      const oldId = await seedOld(120, 'ABCD12', false);
      const freshId = await seedOld(10, 'EFGH34', false);
      const noPlate = await seedOld(120, null, false);
      const stmt = batchStatement(
        sweepOf('vehicleCrossingsAnonymize'),
        90,
        100,
      );
      const [done] = (await execute(stmt.sql, stmt.params)) as Array<{
        affected: number;
      }>;
      expect(done.affected).toBe(1);
      expect(await row(oldId)).toMatchObject({
        plate: '******',
        counted: true,
      });
      expect((await row(oldId)).anonymizedAt).not.toBeNull();
      expect((await row(freshId)).plate).toBe('EFGH34');
      expect((await row(noPlate)).anonymizedAt).toBeNull();
    });

    it('supresión por patente: encuentra los cruces con esa patente o con la de su pasada, borra claves y enmascara', async () => {
      const plate = newPlate();
      const passageId = await (async () => {
        const created = await readPlate(street, plate);
        return (created as { passage: { id: string } }).passage.id;
      })();
      const withPlate = await seedOld(1, plate);
      const viaPassage = await seedOld(1, null);
      await dataSource.query(
        `UPDATE "vehicle_crossings" SET "passageId" = $1, "readBy" = 'other_camera' WHERE "id" = $2`,
        [passageId, viaPassage],
      );
      const other = await seedOld(1, 'ZZZZ99');

      const tx = createErasureTransaction(execute);
      const request = {
        kind: 'plate' as const,
        organizationId: orgId,
        key: plateKey(plate),
        criterion: plate,
      } as never;
      const found = await tx.findCrossings(request, 50);
      expect(found.map((c) => c.id).sort()).toEqual(
        [withPlate, viaPassage].sort(),
      );
      const done = await tx.anonymizeCrossings({
        read: found,
        snapshotIds: found.map((c) => c.id),
        frameIds: found.map((c) => c.id),
      });
      expect(done).toBe(2);
      expect(await row(withPlate)).toMatchObject({
        plate: '******',
        snapshotKey: null,
        frameKey: null,
      });
      expect((await row(viaPassage)).snapshotKey).toBeNull();
      expect((await row(other)).plate).toBe('ZZZZ99');
      // Por RUT no hay cruces que suprimir.
      expect(
        await tx.findCrossings(
          { ...(request as object), kind: 'rut' } as never,
          50,
        ),
      ).toEqual([]);
    });

    it('supresión: si R2 no pudo borrar una clave, esa referencia se conserva para reintentar', async () => {
      const plate = newPlate();
      const id = await seedOld(1, plate);
      const tx = createErasureTransaction(execute);
      const request = {
        kind: 'plate' as const,
        organizationId: orgId,
        key: plateKey(plate),
        criterion: plate,
      } as never;
      const found = await tx.findCrossings(request, 50);
      await tx.anonymizeCrossings({
        read: found,
        snapshotIds: [id],
        frameIds: [],
      });
      const saved = await row(id);
      expect(saved.snapshotKey).toBeNull();
      expect(saved.frameKey).not.toBeNull();
      // La fila ya quedó anonimizada: el reintento de las imágenes lo cubre la barrida de imágenes (anonymizedAt IS NOT NULL).
      const sweep = sweepOf('vehicleCrossingImages');
      const batch = mediaBatchStatement(sweep, 30, 100, []);
      const pending = (await execute(batch.sql, batch.params)) as Array<{
        id: string;
      }>;
      expect(pending.map((r) => r.id)).toContain(id);
    });
  });

  // ------------------------------------------- recálculo al encender countsTraffic
  describe('recálculo al encender countsTraffic', () => {
    const setCounts = (camera: FakeCamera, countsTraffic: boolean): void => {
      camera.lprSettings = { ...camera.lprSettings, countsTraffic };
    };
    const snapshot = async () =>
      (
        await crossingsRepo.find({
          where: { organizationId: orgId },
          order: { crossedAt: 'ASC', id: 'ASC' },
        })
      ).map(({ id, counted, readBy, passageId }) => ({
        id,
        counted,
        readBy,
        passageId,
      }));

    it('cuenta y vincula el histórico; el cruce con patente gana su pasada a uno anterior sin patente; idempotente', async () => {
      setCounts(gate, false);
      const plate = newPlate();
      await readPlate(street, plate);
      const unplated = await ingest(gate, { crossedAt: Date.now() - 3000 });
      const plated = await ingest(gate, {
        plate,
        crossedAt: Date.now() - 1000,
      });
      const lonely = await ingest(gate, { direction: 'exit' });
      expect((await snapshot()).every((r) => !r.counted)).toBe(true);

      setCounts(gate, true);
      expect(await recount.recountCamera(gate.id)).toEqual({
        counted: 3,
        failed: 0,
      });
      const [passage] = await passagesRepo.find({
        where: { organizationId: orgId },
      });
      expect(await row(plated.id)).toMatchObject({
        counted: true,
        readBy: 'self',
        passageId: passage.id,
      });
      expect(await row(unplated.id)).toMatchObject({
        counted: true,
        readBy: 'none',
        passageId: null,
      });
      expect(await row(lonely.id)).toMatchObject({
        counted: true,
        readBy: 'none',
      });

      const first = await snapshot();
      expect(await recount.recountCamera(gate.id)).toEqual({
        counted: 0,
        failed: 0,
      });
      expect(await snapshot()).toEqual(first);
    });

    it('sin patente: other_camera, una pasada por cruce, y respeta los enlaces ya hechos', async () => {
      await readPlate(street, newPlate());
      const live = await ingest(gate); // ya contado: consume la pasada
      setCounts(gate, false);
      await readPlate(street, newPlate());
      const a = await ingest(gate);
      const b = await ingest(gate);
      setCounts(gate, true);

      // Dos recálculos a la vez (arranque + PATCH): la cola los serializa.
      recount.schedule(gate.id);
      recount.schedule(gate.id);
      await recount.flush();

      const rows = await snapshot();
      expect(rows.every((r) => r.counted)).toBe(true);
      const ids = rows.map((r) => r.passageId).filter((p) => p !== null);
      expect(ids).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
      expect((await row(live.id)).passageId).toBe(live.passageId);
      expect((await row(a.id)).readBy).toBe('other_camera');
      expect((await row(b.id)).readBy).toBe('none');
    });

    it('no toca cruces anonimizados, ni cámaras que no cuentan; apagar conserva el histórico', async () => {
      const counted = await ingest(gate);
      setCounts(gate, false);
      const off = await ingest(gate);
      const anonymized = await ingest(gate);
      await crossingsRepo.update(anonymized.id, { anonymizedAt: new Date() });

      expect(await recount.recountCamera(gate.id)).toEqual({
        counted: 0,
        failed: 0,
      });
      expect((await row(counted.id)).counted).toBe(true);
      expect((await row(off.id)).counted).toBe(false);

      setCounts(gate, true);
      await recount.recountCamera(gate.id);
      expect((await row(off.id)).counted).toBe(true);
      expect((await row(anonymized.id)).counted).toBe(false);
    });

    it('al arrancar recalcula solo las cámaras que cuentan (despliegue con la bandera ya encendida)', async () => {
      setCounts(gate, false);
      const pending = await ingest(gate);
      const diagnostic = await ingest(street);
      setCounts(gate, true);

      recount.onApplicationBootstrap();
      await recount.flush();

      expect((await row(pending.id)).counted).toBe(true);
      expect((await row(diagnostic.id)).counted).toBe(false);
    });

    it('recorre más de un lote', async () => {
      setCounts(gate, false);
      const total = RECOUNT_BATCH_SIZE + 5;
      const base = Date.now() - 3_600_000;
      await crossingsRepo.insert(
        Array.from({ length: total }, (_, i) => ({
          organizationId: orgId,
          cameraId: gate.id,
          vehicleUid: i + 1,
          direction: 'entry' as const,
          crossedAt: new Date(base + i * 1000),
          firstSeenAt: new Date(base + i * 1000 - 500),
        })),
      );
      setCounts(gate, true);
      expect(await recount.recountCamera(gate.id)).toEqual({
        counted: total,
        failed: 0,
      });
    });
  });

  // ------------------------------------------- camino real de la confirmación
  describe('confirmación por el camino de producción (DI de Nest + HubGateway real)', () => {
    it('DetectionsService request-scoped + relay_pulsed del hub guardan openConfirmedAt', async () => {
      const resident = {
        id: randomUUID(),
        active: true,
        accessLevel: 'residente',
        ownerId: randomUUID(),
        owner: null,
      };
      const moduleRef = await Test.createTestingModule({
        providers: [
          DetectionsService,
          OpenConfirmationRecorder,
          HubGateway,
          HubAuthFailureLimiter,
          HubCredentialCache,
          { provide: HubEventAuditor, useValue: {} },
          { provide: getRepositoryToken(Hub), useValue: {} },
          {
            provide: getRepositoryToken(PlateDetection),
            useValue: detectionsRepo,
          },
          {
            provide: getRepositoryToken(AccessAttempt),
            useValue: attemptsRepo,
          },
          {
            provide: getRepositoryToken(CameraEntity),
            useValue: camerasRepo(),
          },
          {
            // Como en producción: request-scoped (TenantContextService) y contagia
            // el scope a DetectionsService.
            provide: VehiclesService,
            scope: Scope.REQUEST,
            useFactory: () => ({
              findByPlate: jest.fn().mockResolvedValue(resident),
            }),
          },
          {
            provide: NotificationsService,
            useValue: {
              notifyByRoleForOrganization: jest.fn().mockResolvedValue([]),
              notify: jest.fn().mockResolvedValue([]),
            },
          },
          {
            provide: UsersService,
            useValue: {
              isActiveMemberOfOrganization: jest.fn().mockResolvedValue(true),
            },
          },
          { provide: DoorOpenAuditor, useValue: { record: jest.fn() } },
          { provide: VisitsService, useValue: {} },
          { provide: MediaService, useValue: asMediaService(media) },
          { provide: ConfigService, useValue: noConfig },
          {
            provide: VehiclePassagesService,
            useValue: new VehiclePassagesService(dataSource, noConfig),
          },
          {
            provide: GateSafetyService,
            useValue: asGateSafetyService(createGateSafetyDouble()),
          },
        ],
      }).compile();
      await moduleRef.init(); // corre onModuleInit como en el arranque

      try {
        const gateway = moduleRef.get(HubGateway);
        const emit = jest.fn();
        const hubSocket = {
          id: 'sock-gate',
          data: {
            hub: {
              hubId: 'gate-porton-01',
              type: HubType.PHYSICAL_HUB,
              organizationId: orgId,
              accessType: 'vehicular',
            },
            authRevocation: 0,
          },
          disconnected: false,
          emit,
          disconnect: jest.fn(),
        } as unknown as Parameters<HubGateway['handleConnection']>[0];
        gateway.handleConnection(hubSocket);

        const contextId = ContextIdFactory.create();
        moduleRef.registerRequestByContextId({}, contextId);
        const service = await moduleRef.resolve(DetectionsService, contextId);
        const created = await service.createDetection(
          {
            cameraId: access.mountPath,
            plate: newPlate(),
            meta: { direction: 'entry', direction_source: 'line' },
          },
          orgId,
        );
        await service.flushImageUploads();
        const attemptId = (created as { attempt: { id: string } }).attempt.id;
        const order = emit.mock.calls.find(
          (call: unknown[]) => call[0] === 'hub:door_open',
        ) as [string, { commandId: string }];
        expect(order).toBeDefined();

        gateway.handleStateChange(hubSocket, {
          state: 'relay_pulsed',
          commandId: order[1].commandId,
        });
        await moduleRef.get(OpenConfirmationRecorder).flush();

        const attempt = await attemptsRepo.findOneByOrFail({ id: attemptId });
        expect(attempt.openConfirmedAt).not.toBeNull();
      } finally {
        await moduleRef.close();
      }
    });
  });
});
