/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- inspección de mock.calls en tests */
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Camera } from '../cameras/entities/camera.entity';
import { GateSafetyService } from '../gate-safety/gate-safety.service';
import type { HubGateway } from '../hub/hub.gateway';
import type { DoorOpenAuditor } from '../hub/door-open-auditor';
import type { NotificationsService } from '../notifications/notifications.service';
import { anyString } from '../test-utils/matchers';
import {
  asPassagesService,
  createPassagesDouble,
} from '../test-utils/passages.double';
import type { UsersService } from '../users/users.service';
import type { Visit } from '../visits/entities/visit.entity';
import type { VisitsService } from '../visits/visits.service';
import type { VehiclesService } from '../vehicles/vehicles.service';
import type { CreatePlateDetectionDto } from './dto/create-plate-detection.dto';
import type { AccessAttempt } from './entities/access-attempt.entity';
import type { PlateDetection } from './entities/plate-detection.entity';
import { DetectionsService } from './detections.service';
import { asMediaService, createMediaDouble } from './media.double';
import {
  createReasonQbDouble,
  type ReasonQbDouble,
} from './gate-safety.double';
import { HELD_START_SUFFIX_PATTERN } from '../gate-safety/gate-safety.types';

const CAMERA_ID = '11111111-1111-4111-8111-111111111111';
const GATE_CAMERA_ID = '33333333-3333-4333-8333-333333333333';
const ORG = 'org-gate';

const GATE_CAMERA = {
  id: GATE_CAMERA_ID,
  organizationId: ORG,
  mountPath: 'acceso-hd',
  active: true,
  enableGuardian: true,
  guardianZones: [
    {
      points: [
        { x: 0.1, y: 0.1 },
        { x: 0.5, y: 0.1 },
        { x: 0.3, y: 0.6 },
      ],
      type: 'gate-safety',
    },
  ],
} as unknown as Camera;

const dto: CreatePlateDetectionDto = { cameraId: CAMERA_ID, plate: 'ABCD12' };

/** Ningún `update` del repositorio toca la decisión ni el motivo: solo `openOrderedAt`. */
function expectOnlyOpenOrderedWritten(repo: { update: jest.Mock }): void {
  const calls = repo.update.mock.calls as Array<
    [unknown, Record<string, unknown>]
  >;
  for (const [, set] of calls) {
    expect(Object.keys(set)).toEqual(['openOrderedAt']);
  }
}

/**
 * Punto de integración del interlock en `DetectionsService`: con un
 * `GateSafetyService` REAL y la señal de presencia controlada por el test.
 */
describe('DetectionsService — interlock de la puerta peatonal (apertura por patente)', () => {
  let service: DetectionsService;
  let gateSafety: GateSafetyService;
  let gateCameras: Camera[];
  let hubGateway: { sendDoorOpen: jest.Mock };
  let doorOpenAuditor: { record: jest.Mock; recordHold: jest.Mock };
  let attemptsRepo: {
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let notifications: { notify: jest.Mock; resolveByRef: jest.Mock };

  const reportPresence = (occupied: boolean) =>
    gateSafety.recordPresence(ORG, {
      cameraId: GATE_CAMERA_ID,
      occupied,
      observedAt: Date.now(),
    });

  /** Avanza el reloj como lo haría el worker: un reporte por segundo. */
  async function advanceWithHeartbeat(occupied: boolean, ms: number) {
    for (let elapsed = 0; elapsed < ms; elapsed += 500) {
      if (elapsed % 1000 === 0) await reportPresence(occupied);
      await jest.advanceTimersByTimeAsync(500);
    }
  }

  let reasonQb: ReasonQbDouble;
  const reasonWrites = () => reasonQb.suffixes();

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();

    gateCameras = [];
    gateSafety = new GateSafetyService(
      {
        find: jest.fn(() => Promise.resolve(gateCameras)),
        findOne: jest.fn(() => Promise.resolve(GATE_CAMERA)),
      } as unknown as Repository<Camera>,
      { get: () => undefined } as unknown as ConfigService,
    );

    const detectionsRepo = {
      create: jest.fn((d: object) => ({ ...d }) as unknown as PlateDetection),
      save: jest.fn((e: object) =>
        Promise.resolve({
          id: 'detection-1',
          createdAt: new Date(),
          organizationId: ORG,
          ...e,
        } as unknown as PlateDetection),
      ),
    };
    reasonQb = createReasonQbDouble();
    attemptsRepo = {
      create: jest.fn((d: object) => ({ ...d }) as unknown as AccessAttempt),
      save: jest.fn((e: object) =>
        Promise.resolve({ id: 'attempt-1', ...e } as unknown as AccessAttempt),
      ),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: jest.fn(() => reasonQb.qb),
    };
    hubGateway = { sendDoorOpen: jest.fn().mockReturnValue(1) };
    doorOpenAuditor = { record: jest.fn(), recordHold: jest.fn() };
    notifications = {
      notify: jest.fn().mockResolvedValue([]),
      resolveByRef: jest.fn().mockResolvedValue(1),
    };
    const visit = {
      id: 'visit-1',
      status: 'pending',
      visitorName: 'Visitante',
      host: { id: 'host-1' },
    } as unknown as Visit;
    const visits = {
      validateAccess: jest
        .fn()
        .mockResolvedValue({ valid: true, visit, message: 'ok' }),
      checkIn: jest.fn().mockResolvedValue(visit),
      checkOut: jest.fn(),
    };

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
      {
        findByPlate: jest.fn().mockResolvedValue(null),
      } as unknown as VehiclesService,
      notifications as unknown as NotificationsService,
      {
        isActiveMemberOfOrganization: jest.fn().mockResolvedValue(true),
      } as unknown as UsersService,
      hubGateway as unknown as HubGateway,
      doorOpenAuditor as unknown as DoorOpenAuditor,
      visits as unknown as VisitsService,
      asMediaService(createMediaDouble()),
      { get: () => undefined } as unknown as ConfigService,
      asPassagesService(
        createPassagesDouble({
          saveDetection: (d) => detectionsRepo.save(d),
          saveAttempt: (a) => attemptsRepo.save(a),
        }),
      ),
      gateSafety,
    );
  });

  afterEach(async () => {
    gateSafety.onModuleDestroy();
    // Deja correr los registros pendientes antes de soltar los espías del logger.
    await jest.advanceTimersByTimeAsync(0);
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('sin zona gate-safety en el condominio: abre sincrónicamente como siempre (sin rastro de retención)', async () => {
    await service.createDetection(dto, ORG);

    expect(hubGateway.sendDoorOpen).toHaveBeenCalledTimes(1);
    expect(hubGateway.sendDoorOpen).toHaveBeenCalledWith(
      { hubId: null, organizationId: ORG },
      { type: 'vehicular', plate: 'ABCD12', commandId: anyString() },
    );
    expect(doorOpenAuditor.record).toHaveBeenCalledTimes(1);
    expect(doorOpenAuditor.recordHold).not.toHaveBeenCalled();
    expect(attemptsRepo.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('zona configurada y puerta libre: abre en la misma request', async () => {
    gateCameras = [GATE_CAMERA];
    await reportPresence(false);

    await service.createDetection(dto, ORG);

    expect(hubGateway.sendDoorOpen).toHaveBeenCalledTimes(1);
    expect(doorOpenAuditor.recordHold).not.toHaveBeenCalled();
  });

  it('persona en la puerta: la request responde SIN abrir ni esperar el plazo; abre cuando queda libre', async () => {
    gateCameras = [GATE_CAMERA];
    await reportPresence(true);

    // Si esperara el plazo, este await no terminaría: el reloj está congelado.
    const result = await service.createDetection(dto, ORG);

    expect(result.attempt?.decision).toBe('Permitido');
    expect(hubGateway.sendDoorOpen).not.toHaveBeenCalled();
    expect(doorOpenAuditor.record).not.toHaveBeenCalled();
    expect(doorOpenAuditor.recordHold).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'held', detectionId: 'detection-1' }),
    );
    expect(reasonWrites()).toEqual([
      expect.stringContaining(
        'Apertura retenida: persona en la puerta peatonal',
      ),
    ]);

    await advanceWithHeartbeat(true, 4000);
    expect(hubGateway.sendDoorOpen).not.toHaveBeenCalled();

    await reportPresence(false);
    await jest.advanceTimersByTimeAsync(500);

    // Una sola orden, creada AL abrir y con su auditoría normal.
    expect(hubGateway.sendDoorOpen).toHaveBeenCalledTimes(1);
    expect(doorOpenAuditor.record).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'lpr', accessType: 'vehicular' }),
    );
    const sent = hubGateway.sendDoorOpen.mock.calls[0][1] as {
      commandId: string;
    };
    expect(doorOpenAuditor.recordHold).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: 'released',
        commandId: sent.commandId,
        heldMs: expect.any(Number) as number,
      }),
    );
    const writes = reasonWrites();
    expect(writes[writes.length - 1]).toMatch(
      /Apertura retenida \d+ s: persona en la puerta peatonal$/,
    );
    // La decisión del intento NO se reescribe (solo el texto del motivo); lo único que se
    // escribe con `update` es el instante de la orden (`openOrderedAt`, métrica de respuesta).
    expectOnlyOpenOrderedWritten(attemptsRepo);
    // El desenlace reemplaza al sufijo de "retenida" en la misma sentencia (un solo sufijo al final).
    expect(reasonQb.qb.set).toHaveBeenCalledTimes(2);
    expect(reasonQb.qb.setParameters).toHaveBeenLastCalledWith(
      expect.objectContaining({ strip: HELD_START_SUFFIX_PATTERN }),
    );
  });

  it('la persona no se va: tras 30 s se CANCELA (no abre), queda registrado y se avisa a los conserjes', async () => {
    gateCameras = [GATE_CAMERA];
    await reportPresence(true);
    await service.createDetection(dto, ORG);
    notifications.notify.mockClear();

    await advanceWithHeartbeat(true, 29500);
    await reportPresence(true);
    await jest.advanceTimersByTimeAsync(500);

    expect(hubGateway.sendDoorOpen).not.toHaveBeenCalled();
    expect(doorOpenAuditor.record).not.toHaveBeenCalled();
    expect(doorOpenAuditor.recordHold).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: 'cancelled-timeout', heldMs: 30000 }),
    );
    const writes = reasonWrites();
    expect(writes[writes.length - 1]).toMatch(
      /Apertura cancelada: persona en la puerta peatonal durante 30 s$/,
    );
    // A portería del condominio, con la patente enmascarada (AB**12).
    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: 'gate.not-opened',
        recipients: { organizationId: ORG },
        message: expect.stringContaining('AB**12') as unknown,
      }),
    );
  });

  it('cámara de seguridad sin señal (política block): cancela con el motivo de falta de señal', async () => {
    gateCameras = [GATE_CAMERA];

    await service.createDetection(dto, ORG);
    await jest.advanceTimersByTimeAsync(30000);

    expect(hubGateway.sendDoorOpen).not.toHaveBeenCalled();
    expect(doorOpenAuditor.recordHold).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: 'cancelled-no-signal' }),
    );
    const writes = reasonWrites();
    expect(writes[writes.length - 1]).toMatch(
      /Apertura cancelada: sin señal de la cámara de seguridad del portón$/,
    );
  });

  it('un segundo Permitido mientras uno espera NO apila otro pulso: ambos intentos reciben el mismo desenlace', async () => {
    gateCameras = [GATE_CAMERA];
    await reportPresence(true);

    await service.createDetection(dto, ORG);
    await service.createDetection(dto, ORG);

    expect(doorOpenAuditor.recordHold).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'joined' }),
    );

    await reportPresence(false);
    await jest.advanceTimersByTimeAsync(500);

    expect(hubGateway.sendDoorOpen).toHaveBeenCalledTimes(1);
    const released = doorOpenAuditor.recordHold.mock.calls.filter(
      (call) => (call[0] as { event: string }).event === 'released',
    );
    expect(released).toHaveLength(2);
  });

  it('el sufijo se agrega con UN UPDATE atómico en SQL (reason || sufijo), por id y condominio, sin reescribir desde una copia', async () => {
    gateCameras = [GATE_CAMERA];
    await reportPresence(true);
    await service.createDetection(dto, ORG);
    await reportPresence(false);
    await jest.advanceTimersByTimeAsync(500);

    expectOnlyOpenOrderedWritten(attemptsRepo);
    const sets = reasonQb.qb.set.mock.calls.map((call) =>
      (call[0] as { reason: () => string }).reason(),
    );
    // 1) inicio: solo agrega. 2) desenlace: quita el sufijo de inicio y agrega.
    expect(sets[0]).toBe(
      `COALESCE("reason", '') || ' - ' || CAST(:suffix AS text)`,
    );
    expect(sets[1]).toContain('regexp_replace(COALESCE("reason", ');
    expect(sets[1]).toContain('CAST(:strip AS text)');
    expect(sets[1]).toContain(`|| ' - ' || CAST(:suffix AS text)`);
    expect(reasonQb.qb.where).toHaveBeenCalledWith('"id" = :attemptId', {
      attemptId: 'attempt-1',
    });
    expect(reasonQb.qb.andWhere).toHaveBeenCalledWith(
      '"organizationId" = :organizationId',
      expect.anything(),
    );
  });

  it('un fallo al escribir el motivo del intento no rompe la respuesta al worker', async () => {
    gateCameras = [GATE_CAMERA];
    await reportPresence(true);
    reasonQb.qb.execute.mockRejectedValue(new Error('BD caída'));

    await expect(service.createDetection(dto, ORG)).resolves.toMatchObject({
      attempt: { decision: 'Permitido' },
    });
  });
});
