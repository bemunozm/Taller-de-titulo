import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import {
  APPROVE_WITHOUT_OPEN_PERMISSION_MESSAGE,
  DetectionsService,
} from './detections.service';
import { asMediaService, createMediaDouble } from './media.double';
import {
  GATE_SAFETY_LOOKUP_WAIT_MS,
  GateSafetyService,
} from '../gate-safety/gate-safety.service';
import {
  asGateSafetyService,
  createGateSafetyDouble,
  createReasonQbDouble,
  type ReasonQbDouble,
} from './gate-safety.double';
import {
  asPassagesService,
  createPassagesDouble,
  type PassagesDouble,
} from '../test-utils/passages.double';
import type { PlateDetection } from './entities/plate-detection.entity';
import type { AccessAttempt } from './entities/access-attempt.entity';
import type { Camera } from '../cameras/entities/camera.entity';
import type { VehiclesService } from '../vehicles/vehicles.service';
import type { VisitsService } from '../visits/visits.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { UsersService } from '../users/users.service';
import type { HubGateway } from '../hub/hub.gateway';
import type { DoorOpenAuditor } from '../hub/door-open-auditor';
import type { TenantContext } from '../common/tenant/tenant-context.types';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const CTX: TenantContext = { organizationId: ORG, isSuperAdmin: false };
const ATTEMPT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const DETECTION_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const REGISTER_CAMERA_ID = 'cccccccc-0000-4000-8000-00000000000c';
const ACCESS_CAMERA_ID = 'aaaaaaaa-0000-4000-8000-00000000000a';
const responder = {
  id: 'conserje-1',
  name: 'Conserje Uno',
  canOpenGate: true,
};
const noConfig = { get: () => undefined } as unknown as ConfigService;

interface ChainQb {
  execute: jest.Mock;
  [method: string]: unknown;
}

/** QueryBuilder that returns itself for every chained call. */
function chainQb(affected: number): ChainQb {
  const qb: ChainQb = { execute: jest.fn().mockResolvedValue({ affected }) };
  for (const method of ['update', 'set', 'where', 'andWhere', 'returning']) {
    qb[method] = jest.fn(() => qb);
  }
  return qb;
}

const gateSafetyDouble = createGateSafetyDouble();

describe('DetectionsService - approving a pending pass opens the gate', () => {
  let attemptsRepo: {
    findOne: jest.Mock;
    update: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let hub: { sendDoorOpen: jest.Mock };
  let auditor: { record: jest.Mock };
  let notificationsService: { notify: jest.Mock; resolveByRef: jest.Mock };
  let claim: ChainQb;
  let errorLog: jest.SpyInstance;
  let service: DetectionsService;

  function pendingAttempt(overrides: Partial<AccessAttempt> = {}) {
    return {
      id: ATTEMPT_ID,
      organizationId: ORG,
      decision: 'Pendiente',
      reason: 'Vehículo no registrado',
      expiresAt: new Date(Date.now() + 60_000),
      detection: { id: DETECTION_ID, plate: 'ABCD12', organizationId: ORG },
      ...overrides,
    };
  }

  /** The claim UPDATE is the first query builder the service asks for. */
  function givenClaim(affected: number): void {
    claim = chainQb(affected);
    attemptsRepo.createQueryBuilder.mockImplementationOnce(() => claim);
  }

  beforeEach(() => {
    attemptsRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: jest.fn(),
    };
    hub = { sendDoorOpen: jest.fn().mockReturnValue(1) };
    auditor = { record: jest.fn() };
    notificationsService = {
      notify: jest.fn().mockResolvedValue([]),
      resolveByRef: jest.fn().mockResolvedValue(1),
    };
    service = new DetectionsService(
      {} as Repository<PlateDetection>,
      attemptsRepo as unknown as Repository<AccessAttempt>,
      {} as Repository<Camera>,
      {} as VehiclesService,
      notificationsService as unknown as NotificationsService,
      {} as UsersService,
      hub as unknown as HubGateway,
      auditor as unknown as DoorOpenAuditor,
      {} as VisitsService,
      asMediaService(createMediaDouble()),
      noConfig,
      asPassagesService(createPassagesDouble()),
      asGateSafetyService(gateSafetyDouble),
    );
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('approve: orders exactly one vehicular open AFTER the claim and audits it as lpr-approval with user and attempt', async () => {
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      responder,
      { decision: 'approved' },
      CTX,
    );

    expect(hub.sendDoorOpen).toHaveBeenCalledTimes(1);
    expect(hub.sendDoorOpen).toHaveBeenCalledWith(
      { hubId: null, organizationId: ORG },
      {
        type: 'vehicular',
        plate: 'ABCD12',
        commandId: expect.any(String) as string,
      },
    );
    const [, command] = hub.sendDoorOpen.mock.calls[0] as [
      unknown,
      { commandId: string },
    ];
    expect(auditor.record).toHaveBeenCalledTimes(1);
    expect(auditor.record).toHaveBeenCalledWith({
      source: 'lpr-approval',
      accessType: 'vehicular',
      organizationId: ORG,
      modules: 1,
      commandId: command.commandId,
      detectionId: DETECTION_ID,
      userId: 'conserje-1',
      attemptId: ATTEMPT_ID,
      plate: 'ABCD12',
    });
    // The decision is persisted before the order goes out.
    expect(claim.execute.mock.invocationCallOrder[0]).toBeLessThan(
      hub.sendDoorOpen.mock.invocationCallOrder[0],
    );
    expect(result.decision).toBe('approved');
    expect(result.attempt.decision).toBe('Permitido');
    expect(result.gate).toEqual({ opened: true, modules: 1 });
  });

  describe('gate-safety interlock: a human-triggered opening never waits', () => {
    let reasonQb: ReasonQbDouble;
    beforeEach(() => {
      reasonQb = createReasonQbDouble();
      attemptsRepo.createQueryBuilder.mockImplementation(() => reasonQb.qb);
      gateSafetyDouble.statusForHuman.mockReset().mockResolvedValue(undefined);
      gateSafetyDouble.openWhenClear.mockClear();
    });
    afterEach(() => {
      gateSafetyDouble.statusForHuman.mockReset().mockResolvedValue(undefined);
    });

    it.each([
      [
        'occupied',
        'Apertura con aviso: había una persona en la puerta peatonal',
      ],
      [
        'no-signal',
        'Apertura con aviso: sin señal de la cámara de seguridad del portón',
      ],
    ])(
      'status %s: opens IMMEDIATELY, audits it, returns it and writes the warning suffix',
      async (status, suffix) => {
        gateSafetyDouble.statusForHuman.mockResolvedValue(status);
        attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
        givenClaim(1);

        const result = await service.respondToPendingDetection(
          ATTEMPT_ID,
          responder,
          { decision: 'approved' },
          CTX,
        );

        expect(hub.sendDoorOpen).toHaveBeenCalledTimes(1);
        expect(gateSafetyDouble.openWhenClear).not.toHaveBeenCalled();
        expect(auditor.record).toHaveBeenCalledWith(
          expect.objectContaining({
            source: 'lpr-approval',
            gateSafetyStatus: status,
          }),
        );
        expect(result.gate).toEqual({
          opened: true,
          modules: 1,
          gateSafety: status,
        });
        expect(result.attempt.reason).toMatch(new RegExp(`${suffix}$`));
        expect(reasonQb.suffixes()).toEqual([suffix]);
      },
    );

    it.each(['clear', 'not-configured'])(
      'status %s: opens, reports the status and writes NO warning',
      async (status) => {
        gateSafetyDouble.statusForHuman.mockResolvedValue(status);
        attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
        givenClaim(1);

        const result = await service.respondToPendingDetection(
          ATTEMPT_ID,
          responder,
          { decision: 'approved' },
          CTX,
        );

        expect(result.gate).toEqual({
          opened: true,
          modules: 1,
          gateSafety: status,
        });
        expect(result.attempt.reason).not.toContain('Apertura con aviso');
        expect(reasonQb.suffixes()).toEqual([]);
      },
    );

    it('an unavailable status (statusForHuman never throws) does not block the opening or the response', async () => {
      gateSafetyDouble.statusForHuman.mockResolvedValue(undefined);
      attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
      givenClaim(1);

      const result = await service.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        { decision: 'approved' },
        CTX,
      );

      expect(hub.sendDoorOpen).toHaveBeenCalledTimes(1);
      expect(result.gate).toEqual({ opened: true, modules: 1 });
    });

    it('a status lookup that hangs forever does not delay the order: it is emitted within the bound, the response omits `gateSafety`', async () => {
      const hanging = new GateSafetyService(
        {
          find: jest.fn(() => new Promise(() => undefined)),
          findOne: jest.fn(),
        } as unknown as Repository<Camera>,
        noConfig,
      );
      const slowService = new DetectionsService(
        {} as Repository<PlateDetection>,
        attemptsRepo as unknown as Repository<AccessAttempt>,
        {} as Repository<Camera>,
        {} as VehiclesService,
        {
          notify: jest.fn().mockResolvedValue([]),
          resolveByRef: jest.fn().mockResolvedValue(1),
        } as unknown as NotificationsService,
        {} as UsersService,
        hub as unknown as HubGateway,
        auditor as unknown as DoorOpenAuditor,
        {} as VisitsService,
        asMediaService(createMediaDouble()),
        noConfig,
        asPassagesService(createPassagesDouble()),
        hanging,
      );
      attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
      givenClaim(1);

      const started = Date.now();
      const result = await slowService.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        { decision: 'approved' },
        CTX,
      );

      expect(Date.now() - started).toBeLessThan(GATE_SAFETY_LOOKUP_WAIT_MS);
      expect(hub.sendDoorOpen).toHaveBeenCalledTimes(1);
      expect(result.gate).toEqual({ opened: true, modules: 1 });
      expect(auditor.record).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'lpr-approval' }),
      );
    });

    it('approve without opening or deny: no status read, no warning', async () => {
      gateSafetyDouble.statusForHuman.mockResolvedValue('occupied');
      attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
      givenClaim(1);

      const result = await service.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        { decision: 'approved', openGate: false },
        CTX,
      );

      expect(result.gate).toBeNull();
      expect(gateSafetyDouble.statusForHuman).not.toHaveBeenCalled();
    });
  });

  it('deny: never opens, never audits an opening, gate is null', async () => {
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      responder,
      { decision: 'denied' },
      CTX,
    );

    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
    expect(auditor.record).not.toHaveBeenCalled();
    expect(result.attempt.decision).toBe('Denegado');
    expect(result.gate).toBeNull();
  });

  describe('checkPendingDetectionStatus: el vencimiento no pisa una respuesta (carrera)', () => {
    const expiredAttempt = () =>
      pendingAttempt({ expiresAt: new Date(Date.now() - 1_000) });

    beforeEach(() => {
      (attemptsRepo as unknown as { find: jest.Mock }).find = jest
        .fn()
        .mockResolvedValue([
          {
            id: ATTEMPT_ID,
            organizationId: ORG,
            detection: { id: DETECTION_ID, plate: 'ABCD12' },
          },
        ]);
    });

    it('vence con un UPDATE condicionado a que siga Pendiente y avisa que el portón no se abrió', async () => {
      attemptsRepo.findOne.mockResolvedValue(expiredAttempt());

      const result = await service.checkPendingDetectionStatus(ATTEMPT_ID, CTX);

      expect(result).toEqual({ active: false, reason: 'Detección expirada' });
      expect(attemptsRepo.update).toHaveBeenCalledWith(
        { id: ATTEMPT_ID, decision: 'Pendiente' },
        { decision: 'Expirado', reason: 'Tiempo de decisión expirado' },
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(notificationsService.notify).toHaveBeenCalledWith(
        expect.objectContaining({ eventKey: 'vehicle.pending-expired' }),
      );
    });

    it('si un conserje respondió entre la lectura y el UPDATE: su decisión no se pisa y NO se avisa "no se abrió"', async () => {
      attemptsRepo.findOne
        .mockResolvedValueOnce(expiredAttempt())
        .mockResolvedValueOnce(pendingAttempt({ decision: 'Permitido' }));
      attemptsRepo.update.mockResolvedValue({ affected: 0 });

      const result = await service.checkPendingDetectionStatus(ATTEMPT_ID, CTX);

      expect(result).toEqual({
        active: false,
        reason: 'Intento ya procesado: Permitido',
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(notificationsService.notify).not.toHaveBeenCalled();
    });

    it('el aviso no demora la respuesta (corre en segundo plano)', async () => {
      attemptsRepo.findOne.mockResolvedValue(expiredAttempt());
      notificationsService.notify.mockImplementation(
        () => new Promise(() => undefined),
      );

      await expect(
        service.checkPendingDetectionStatus(ATTEMPT_ID, CTX),
      ).resolves.toEqual({ active: false, reason: 'Detección expirada' });
    });

    it('un intento vigente sigue activo y no escribe nada', async () => {
      attemptsRepo.findOne.mockResolvedValue(pendingAttempt());

      await expect(
        service.checkPendingDetectionStatus(ATTEMPT_ID, CTX),
      ).resolves.toEqual({ active: true });
      expect(attemptsRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('the first response resolves the "vehicle.pending" notice for everyone', () => {
    const ref = { type: 'detection-attempt', id: ATTEMPT_ID };

    it('approve: resolves the notice linked to the attempt as approved, by the responder', async () => {
      attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
      givenClaim(1);

      await service.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        { decision: 'approved' },
        CTX,
      );

      expect(notificationsService.resolveByRef).toHaveBeenCalledTimes(1);
      expect(notificationsService.resolveByRef).toHaveBeenCalledWith(ref, {
        resolution: 'approved',
        resolvedById: 'conserje-1',
      });
      // Se resuelve cuando la decisión ya está escrita.
      expect(claim.execute.mock.invocationCallOrder[0]).toBeLessThan(
        notificationsService.resolveByRef.mock.invocationCallOrder[0],
      );
    });

    it('deny: resolves it as rejected', async () => {
      attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
      givenClaim(1);

      await service.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        { decision: 'denied' },
        CTX,
      );

      expect(notificationsService.resolveByRef).toHaveBeenCalledWith(ref, {
        resolution: 'rejected',
        resolvedById: 'conserje-1',
      });
    });

    it('a lost claim (another response won) or an expired attempt leaves the notice alone', async () => {
      attemptsRepo.findOne
        .mockResolvedValueOnce(pendingAttempt())
        .mockResolvedValueOnce(pendingAttempt({ decision: 'Permitido' }));
      givenClaim(0);

      await expect(
        service.respondToPendingDetection(
          ATTEMPT_ID,
          responder,
          { decision: 'approved' },
          CTX,
        ),
      ).rejects.toThrow(ConflictException);

      expect(notificationsService.resolveByRef).not.toHaveBeenCalled();
    });
  });

  it('lost claim (another response won): 409 and nothing opens', async () => {
    attemptsRepo.findOne
      .mockResolvedValueOnce(pendingAttempt())
      .mockResolvedValueOnce(pendingAttempt({ decision: 'Permitido' }));
    givenClaim(0);

    await expect(
      service.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        { decision: 'approved' },
        CTX,
      ),
    ).rejects.toThrow(ConflictException);
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
    expect(auditor.record).not.toHaveBeenCalled();
  });

  it('already answered when read: 409 without trying the claim or opening', async () => {
    attemptsRepo.findOne.mockResolvedValue(
      pendingAttempt({ decision: 'Permitido' }),
    );

    await expect(
      service.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        { decision: 'approved' },
        CTX,
      ),
    ).rejects.toThrow(ConflictException);
    expect(attemptsRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
  });

  it('expired: 400, marked Expirado, nothing opens', async () => {
    const expired = pendingAttempt({ expiresAt: new Date(Date.now() - 1000) });
    attemptsRepo.findOne
      .mockResolvedValueOnce(expired)
      .mockResolvedValueOnce(expired);
    givenClaim(0);

    await expect(
      service.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        { decision: 'approved' },
        CTX,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(attemptsRepo.update).toHaveBeenCalledWith(
      { id: ATTEMPT_ID, decision: 'Pendiente' },
      { decision: 'Expirado', reason: 'Tiempo de decisión expirado' },
    );
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
    expect(auditor.record).not.toHaveBeenCalled();
  });

  it('attempt of another condominium: 404 (scoped lookup) and nothing opens', async () => {
    // The scoped lookup finds nothing for the actor's condominium.
    attemptsRepo.findOne.mockResolvedValue(null);

    await expect(
      service.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        { decision: 'approved' },
        { organizationId: OTHER_ORG, isSuperAdmin: false },
      ),
    ).rejects.toThrow(NotFoundException);
    expect(attemptsRepo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ATTEMPT_ID, organizationId: OTHER_ORG },
      }),
    );
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
    expect(auditor.record).not.toHaveBeenCalled();
  });

  it('no module connected: stays Permitido, gate.opened=false and the undelivered order is audited', async () => {
    hub.sendDoorOpen.mockReturnValue(0);
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      responder,
      { decision: 'approved' },
      CTX,
    );

    expect(result.attempt.decision).toBe('Permitido');
    expect(result.gate).toEqual({ opened: false, modules: 0 });
    expect(auditor.record).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'lpr-approval', modules: 0 }),
    );
  });

  it('sendDoorOpen throws: the approval stands, opened=false, error logged and audited as undelivered', async () => {
    hub.sendDoorOpen.mockImplementation(() => {
      throw new Error('socket roto');
    });
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      responder,
      { decision: 'approved' },
      CTX,
    );

    expect(result.decision).toBe('approved');
    expect(result.attempt.decision).toBe('Permitido');
    expect(result.gate).toEqual({ opened: false, modules: 0 });
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('socket roto'),
      expect.anything(),
    );
    expect(auditor.record).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'lpr-approval',
        modules: 0,
        userId: 'conserje-1',
        attemptId: ATTEMPT_ID,
      }),
    );
  });

  it('the auditor throwing synchronously does not fail the response either', async () => {
    auditor.record.mockImplementation(() => {
      throw new Error('auditoría caída');
    });
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      responder,
      { decision: 'approved' },
      CTX,
    );

    expect(result.attempt.decision).toBe('Permitido');
    expect(result.gate).toEqual({ opened: false, modules: 0 });
  });

  it('approving WITHOUT the opening permission: 403 in Spanish, no claim, nothing opens, attempt untouched', async () => {
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());

    await expect(
      service.respondToPendingDetection(
        ATTEMPT_ID,
        { ...responder, canOpenGate: false },
        { decision: 'approved' },
        CTX,
      ),
    ).rejects.toThrow(
      new ForbiddenException(APPROVE_WITHOUT_OPEN_PERMISSION_MESSAGE),
    );
    expect(attemptsRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(attemptsRepo.update).not.toHaveBeenCalled();
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
    expect(auditor.record).not.toHaveBeenCalled();
  });

  it('denying WITHOUT the opening permission still works (only detections.approve is needed)', async () => {
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      { ...responder, canOpenGate: false },
      { decision: 'denied' },
      CTX,
    );

    expect(result.attempt.decision).toBe('Denegado');
    expect(result.gate).toBeNull();
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
  });

  it('a Pendiente attempt WITHOUT expiresAt is treated as expired: 400, Expirado, nothing opens', async () => {
    const undated = pendingAttempt({ expiresAt: null });
    attemptsRepo.findOne
      .mockResolvedValueOnce(undated)
      .mockResolvedValueOnce(undated);
    // The claim SQL requires "expiresAt" IS NOT NULL, so it affects no row.
    givenClaim(0);

    await expect(
      service.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        { decision: 'approved' },
        CTX,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(attemptsRepo.update).toHaveBeenCalledWith(
      { id: ATTEMPT_ID, decision: 'Pendiente' },
      { decision: 'Expirado', reason: 'Tiempo de decisión expirado' },
    );
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
    expect(auditor.record).not.toHaveBeenCalled();
  });

  it('a legacy attempt without its own organizationId opens nothing (no fallback to the detection)', async () => {
    attemptsRepo.findOne.mockResolvedValue(
      pendingAttempt({ organizationId: null }),
    );
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      responder,
      { decision: 'approved' },
      { organizationId: null, isSuperAdmin: true },
    );

    expect(result.attempt.decision).toBe('Permitido');
    expect(result.gate).toEqual({ opened: false, modules: 0 });
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
    expect(auditor.record).not.toHaveBeenCalled();
  });

  it('approve with openGate:false: Permitido, no sendDoorOpen, no opening audit, gate null, reason marks it', async () => {
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      responder,
      { decision: 'approved', openGate: false },
      CTX,
    );

    expect(result.decision).toBe('approved');
    expect(result.attempt.decision).toBe('Permitido');
    expect(result.attempt.method).toBe('Manual - Conserje');
    expect(result.attempt.respondedBy).toEqual({
      id: 'conserje-1',
      name: 'Conserje Uno',
    });
    expect(result.attempt.reason).toContain(
      'Aprobado manualmente por conserje sin abrir el portón',
    );
    expect(result.gate).toBeNull();
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
    expect(auditor.record).not.toHaveBeenCalled();
  });

  it('approve with openGate:false and a custom response keeps it and adds the mark', async () => {
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      responder,
      { decision: 'approved', openGate: false, response: 'Ya pasó' },
      CTX,
    );

    expect(result.attempt.reason).toContain(
      'Ya pasó - Aprobado sin abrir el portón',
    );
  });

  it('approve without opening needs only detections.approve: no 403 without the opening permission', async () => {
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      { ...responder, canOpenGate: false },
      { decision: 'approved', openGate: false },
      CTX,
    );

    expect(result.attempt.decision).toBe('Permitido');
    expect(result.gate).toBeNull();
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
  });

  it('openGate:true explicit and absent behave the same (open); without the permission both are 403', async () => {
    for (const body of [
      { decision: 'approved' as const },
      { decision: 'approved' as const, openGate: true },
    ]) {
      attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
      givenClaim(1);
      const result = await service.respondToPendingDetection(
        ATTEMPT_ID,
        responder,
        body,
        CTX,
      );
      expect(result.gate).toEqual({ opened: true, modules: 1 });

      await expect(
        service.respondToPendingDetection(
          ATTEMPT_ID,
          { ...responder, canOpenGate: false },
          body,
          CTX,
        ),
      ).rejects.toThrow(ForbiddenException);
    }
    expect(hub.sendDoorOpen).toHaveBeenCalledTimes(2);
  });

  it('openGate is ignored when denying: Denegado, gate null, never opens', async () => {
    attemptsRepo.findOne.mockResolvedValue(pendingAttempt());
    givenClaim(1);

    const result = await service.respondToPendingDetection(
      ATTEMPT_ID,
      responder,
      { decision: 'denied', openGate: true },
      CTX,
    );

    expect(result.attempt.decision).toBe('Denegado');
    expect(result.attempt.reason).not.toContain('sin abrir');
    expect(result.gate).toBeNull();
    expect(hub.sendDoorOpen).not.toHaveBeenCalled();
  });
});

describe('DetectionsService - which camera asked for the approval', () => {
  const CAMERA_NAMES: Record<string, string> = {
    [REGISTER_CAMERA_ID]: 'Portón HD',
    [ACCESS_CAMERA_ID]: 'Acceso vehicular',
  };

  describe('notification and attempt written when a pending pass is created', () => {
    let passages: PassagesDouble;
    let attemptsRepo: { create: jest.Mock; save: jest.Mock };
    let notifications: { notify: jest.Mock; resolveByRef: jest.Mock };
    let service: DetectionsService;

    beforeEach(() => {
      const camera: Partial<Camera> = {
        id: ACCESS_CAMERA_ID,
        name: 'Acceso vehicular',
        organizationId: ORG,
        active: true,
        enableLpr: true,
        lprSettings: { action: 'access' },
      };
      const detectionsRepo = {
        create: jest.fn((value: object) => ({ ...value })),
        save: jest.fn((value: object) =>
          Promise.resolve({
            id: DETECTION_ID,
            createdAt: new Date(),
            ...value,
          }),
        ),
      };
      attemptsRepo = {
        create: jest.fn((value: object) => ({ ...value })),
        save: jest.fn((value: object) =>
          Promise.resolve({ id: 'att-1', ...value }),
        ),
      };
      notifications = {
        notify: jest.fn().mockResolvedValue([]),
        resolveByRef: jest.fn().mockResolvedValue(1),
      };
      passages = createPassagesDouble({
        saveDetection: (d) => detectionsRepo.save(d) as Promise<PlateDetection>,
        saveAttempt: (a) => attemptsRepo.save(a) as Promise<AccessAttempt>,
      });
      service = new DetectionsService(
        detectionsRepo as unknown as Repository<PlateDetection>,
        attemptsRepo as unknown as Repository<AccessAttempt>,
        {
          findOne: jest.fn().mockResolvedValue(camera),
        } as unknown as Repository<Camera>,
        {
          findByPlate: jest.fn().mockResolvedValue(null),
        } as unknown as VehiclesService,
        notifications as unknown as NotificationsService,
        {} as UsersService,
        { sendDoorOpen: jest.fn() } as unknown as HubGateway,
        { record: jest.fn() } as unknown as DoorOpenAuditor,
        {
          validateAccess: jest
            .fn()
            .mockResolvedValue({ valid: false, message: 'sin visita' }),
        } as unknown as VisitsService,
        asMediaService(createMediaDouble()),
        noConfig,
        asPassagesService(passages),
        asGateSafetyService(gateSafetyDouble),
      );
    });

    it('the UNKNOWN_VEHICLE notification carries cameraId and cameraName of the deciding camera', async () => {
      await service.createDetection(
        { cameraId: ACCESS_CAMERA_ID, plate: 'ab-cd12' },
        ORG,
      );

      expect(notifications.notify).toHaveBeenCalledTimes(1);
      const calls = notifications.notify.mock.calls as unknown[][];
      const notice = calls[0][0] as {
        eventKey: string;
        data: Record<string, unknown>;
        response: { ref: { type: string } };
      };
      expect(notice.eventKey).toBe('vehicle.pending');
      // Pide respuesta: se resuelve para todos por el vínculo con el intento.
      expect(notice.response.ref.type).toBe('detection-attempt');
      expect(notice.data).toMatchObject({
        cameraId: ACCESS_CAMERA_ID,
        cameraName: 'Acceso vehicular',
      });
    });

    it('the pending attempt stores the camera that asked, and passes it to the promotion path', async () => {
      await service.createDetection(
        { cameraId: ACCESS_CAMERA_ID, plate: 'ab-cd12' },
        ORG,
      );

      expect(attemptsRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: 'Pendiente',
          requestedByCameraId: ACCESS_CAMERA_ID,
        }),
      );
      const [attempt] = passages.saveAttempt.mock.calls[0];
      expect(attempt.requestedByCameraId).toBe(ACCESS_CAMERA_ID);
    });
  });

  describe('presentation of a promoted pending attempt', () => {
    function promotedAttempt() {
      // A pass started by the register-only camera and promoted by the access
      // camera: the attempt keeps the FIRST detection (register-only camera).
      return {
        id: ATTEMPT_ID,
        organizationId: ORG,
        decision: 'Pendiente',
        requestedByCameraId: ACCESS_CAMERA_ID,
        detection: {
          id: DETECTION_ID,
          plate: 'ABCD12',
          cameraId: REGISTER_CAMERA_ID,
          organizationId: ORG,
        },
      };
    }

    function build(attempt: object) {
      const qb: Record<string, unknown> = {};
      for (const method of [
        'leftJoinAndSelect',
        'leftJoin',
        'addSelect',
        'where',
        'andWhere',
        'orderBy',
      ]) {
        qb[method] = jest.fn(() => qb);
      }
      qb.getOne = jest.fn().mockResolvedValue(attempt);
      qb.getMany = jest.fn().mockResolvedValue([attempt]);
      qb.update = jest.fn(() => qb);
      qb.set = jest.fn(() => qb);
      qb.returning = jest.fn(() => qb);
      qb.execute = jest.fn().mockResolvedValue({ affected: 0 });
      const cameras = {
        find: jest.fn(() =>
          Promise.resolve(
            Object.entries(CAMERA_NAMES).map(([id, name]) => ({ id, name })),
          ),
        ),
      };
      return new DetectionsService(
        {} as Repository<PlateDetection>,
        {
          createQueryBuilder: jest.fn(() => qb),
        } as unknown as Repository<AccessAttempt>,
        cameras as unknown as Repository<Camera>,
        {} as VehiclesService,
        {
          notify: jest.fn().mockResolvedValue([]),
          resolveByRef: jest.fn().mockResolvedValue(1),
        } as unknown as NotificationsService,
        {} as UsersService,
        {} as HubGateway,
        { record: jest.fn() } as unknown as DoorOpenAuditor,
        {} as VisitsService,
        asMediaService(createMediaDouble()),
        noConfig,
        asPassagesService(createPassagesDouble()),
        asGateSafetyService(gateSafetyDouble),
      );
    }

    it('GET attempts/:id exposes the ACCESS camera as requestedByCamera (detection.cameraName stays the first reading)', async () => {
      const service = build(promotedAttempt());

      const view = await service.findAttemptById(ATTEMPT_ID, CTX, null);

      expect(view.requestedByCamera).toEqual({
        id: ACCESS_CAMERA_ID,
        name: 'Acceso vehicular',
      });
      expect(view.detection?.cameraName).toBe('Portón HD');
    });

    it('GET /detections/pending exposes requestedByCamera too', async () => {
      const service = build(promotedAttempt());

      const [item] = await service.listPendingDetections(CTX);

      expect(item.requestedByCamera).toEqual({
        id: ACCESS_CAMERA_ID,
        name: 'Acceso vehicular',
      });
    });

    it('an attempt that never asked for approval has requestedByCamera null', async () => {
      const service = build({
        ...promotedAttempt(),
        decision: 'Registrado',
        requestedByCameraId: null,
      });

      const view = await service.findAttemptById(ATTEMPT_ID, CTX, null);

      expect(view.requestedByCamera).toBeNull();
    });
  });
});
