import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { TenantActor } from '../common/tenant/tenant-actor';
import type { UsersService } from '../users/users.service';
import { createMediaServiceKit } from '../test-utils/media-service.fake';
import type { DisabledUserAnonymizer } from './disabled-user-anonymizer.service';
import type {
  ErasureRepository,
  ErasureTransaction,
  MatchedDetection,
  MatchedRecord,
  MatchedSession,
  MatchScope,
} from './erasure.repository';
import type { SubjectErasureRequest } from './erasure-request';
import type { ClearedDetectionKeys } from './retention.repository';
import {
  ERASURE_MAX_ROWS_PER_CATEGORY,
  PrivacyErasureService,
} from './privacy-erasure.service';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ORG_B = '1c6e7e46-3a7b-4a64-8e27-6c9a4f4d1b02';
const USER_ID = '2d7f8f57-4b8c-4b75-9f38-7dab5a5e2c03';
const RUT = '12.345.678-5';
const PLATE = 'BB-CD 12';

function actor(overrides: Partial<TenantActor> = {}): TenantActor {
  return {
    userId: 'admin-1',
    organizationId: ORG_A,
    isSuperAdmin: false,
    permissionNames: new Set(['privacy.manage']),
    familyId: null,
    ...overrides,
  };
}

/** Coincidencias por alcance (`erasable` / `kept`) que devuelve el doble. */
interface Matches {
  visits: Record<MatchScope, MatchedRecord[]>;
  sessions: Record<MatchScope, MatchedSession[]>;
  detections: Record<MatchScope, MatchedDetection[]>;
  vehicles: Record<MatchScope, MatchedRecord[]>;
}

function noMatches(): Matches {
  return {
    visits: { erasable: [], kept: [] },
    sessions: { erasable: [], kept: [] },
    detections: { erasable: [], kept: [] },
    vehicles: { erasable: [], kept: [] },
  };
}

function ids(prefix: string, count: number): MatchedRecord[] {
  return Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}` }));
}

function fakeTransaction(matches: Matches) {
  const take = <T>(rows: T[], limit: number) =>
    Promise.resolve(rows.slice(0, limit));
  return {
    findVisits: jest.fn(
      (_request: SubjectErasureRequest, scope: MatchScope, limit: number) =>
        take(matches.visits[scope], limit),
    ),
    anonymizeVisits: jest.fn((visitIds: readonly string[]) =>
      Promise.resolve(visitIds.length),
    ),
    findSessions: jest.fn(
      (
        _request: SubjectErasureRequest,
        _visitIds: readonly string[],
        scope: MatchScope,
        limit: number,
      ) => take(matches.sessions[scope], limit),
    ),
    anonymizeSessions: jest.fn((sessionIds: readonly string[]) =>
      Promise.resolve(sessionIds.length),
    ),
    findDetections: jest.fn(
      (_request: SubjectErasureRequest, scope: MatchScope, limit: number) =>
        take(matches.detections[scope], limit),
    ),
    anonymizeDetections: jest.fn<
      Promise<{ detections: number; accessAttempts: number }>,
      [readonly string[], ClearedDetectionKeys]
    >((detectionIds) =>
      Promise.resolve({
        detections: detectionIds.length,
        accessAttempts: detectionIds.length,
      }),
    ),
    findCrossings: jest.fn().mockResolvedValue([]),
    anonymizeCrossings: jest.fn().mockResolvedValue(0),
    anonymizePassages: jest.fn().mockResolvedValue(0),
    findVisitorVehicles: jest.fn(
      (_request: SubjectErasureRequest, scope: MatchScope, limit: number) =>
        take(matches.vehicles[scope], limit),
    ),
    deleteVisitorVehicles: jest.fn((vehicleIds: readonly string[]) =>
      Promise.resolve(vehicleIds.length),
    ),
    deleteNotifications: jest.fn().mockResolvedValue(0),
    deletePendingActions: jest.fn().mockResolvedValue(0),
    purgeHouseholdInvitations: jest.fn().mockResolvedValue(0),
    purgeBiometrics: jest
      .fn<
        ReturnType<ErasureTransaction['purgeBiometrics']>,
        [SubjectErasureRequest]
      >()
      .mockResolvedValue({
        consentsRevoked: 0,
        posesPurged: 0,
        photos: [],
        userIds: [],
      }),
  } satisfies ErasureTransaction;
}

describe('PrivacyErasureService (Fase 4 · P7.R)', () => {
  let matches: Matches;
  let tx: ReturnType<typeof fakeTransaction>;
  let inTransaction: jest.Mock;
  let execute: jest.Mock;
  let assertCanAnonymizeForActor: jest.Mock;
  let anonymize: jest.Mock;
  let service: PrivacyErasureService;
  let kit: ReturnType<typeof createMediaServiceKit>;

  beforeEach(() => {
    kit = createMediaServiceKit();
    matches = noMatches();
    tx = fakeTransaction(matches);
    execute = jest.fn().mockResolvedValue([]);
    inTransaction = jest.fn(
      (work: (transaction: ErasureTransaction) => Promise<unknown>) => work(tx),
    );
    assertCanAnonymizeForActor = jest.fn().mockResolvedValue(undefined);
    anonymize = jest.fn().mockResolvedValue({
      alreadyAnonymized: false,
      picturesDeleted: 0,
      picturePending: false,
    });
    service = new PrivacyErasureService(
      { inTransaction, execute } as unknown as ErasureRepository,
      { assertCanAnonymizeForActor } as unknown as UsersService,
      { anonymize } as unknown as DisabledUserAnonymizer,
      kit.media,
    );
  });

  describe('por RUT', () => {
    it('anonimiza lo terminal, omite lo vigente y lo informa en conteos (todo en una transacción)', async () => {
      matches.visits.erasable = [{ id: 'v-done' }, { id: 'v-denied' }];
      matches.visits.kept = [{ id: 'v-active' }];
      matches.sessions.erasable = [{ id: 's-done', sessionKey: 'sess-done' }];
      matches.sessions.kept = [{ id: 's-live', sessionKey: 'sess-live' }];
      tx.deleteNotifications.mockResolvedValue(3);
      tx.deletePendingActions.mockResolvedValue(1);

      const result = await service.erase({ rut: RUT }, actor());

      expect(inTransaction).toHaveBeenCalledTimes(1);
      const request = {
        kind: 'rut',
        key: '123456785',
        organizationId: ORG_A,
      };
      expect(tx.findVisits).toHaveBeenCalledWith(
        request,
        'erasable',
        ERASURE_MAX_ROWS_PER_CATEGORY + 1,
      );
      expect(tx.anonymizeVisits).toHaveBeenCalledWith(['v-done', 'v-denied']);
      expect(tx.findSessions).toHaveBeenCalledWith(
        request,
        ['v-done', 'v-denied', 'v-active'],
        'erasable',
        ERASURE_MAX_ROWS_PER_CATEGORY + 1,
      );
      expect(tx.anonymizeSessions).toHaveBeenCalledWith(['s-done']);
      expect(tx.deleteNotifications).toHaveBeenCalledWith(
        request,
        {
          visitIds: ['v-done', 'v-denied'],
          sessionKeys: ['s-done', 'sess-done'],
          detectionIds: [],
        },
        {
          visitIds: ['v-active'],
          sessionKeys: ['s-live', 'sess-live'],
          detectionIds: [],
        },
        ERASURE_MAX_ROWS_PER_CATEGORY,
      );
      expect(tx.deletePendingActions).toHaveBeenCalledWith(
        ORG_A,
        ['s-done', 'sess-done'],
        ERASURE_MAX_ROWS_PER_CATEGORY,
      );
      expect(result).toEqual({
        criterion: 'rut',
        organizationId: ORG_A,
        anonymized: {
          visits: 2,
          conciergeSessions: 1,
          detections: 0,
          accessAttempts: 0,
          users: 0,
          invitations: 0,
          biometricConsents: 0,
        },
        deleted: {
          notifications: 3,
          pendingActions: 1,
          biometricPoses: 0,
          visitorVehicles: 0,
        },
        skipped: {
          visits: 1,
          conciergeSessions: 1,
          detections: 0,
          visitorVehicles: 0,
        },
        imagesPendingDeletion: 0,
        complete: true,
      });
    });

    it('biometría: revoca el consentimiento y purga las poses en la misma transacción; borra los recortes en R2 DESPUÉS', async () => {
      const faceKey = (n: number) =>
        `users/0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01/face/00000000-0000-4000-8000-00000000000${n}.jpg`;
      [faceKey(1), faceKey(2)].forEach(kit.seed);
      tx.purgeBiometrics.mockResolvedValue({
        consentsRevoked: 1,
        posesPurged: 2,
        userIds: [],
        photos: [
          { id: 'e-1', photoKey: faceKey(1) },
          { id: 'e-2', photoKey: faceKey(2) },
        ],
      });
      // Orden: la purga corre dentro de la transacción; el borrado del objeto, después.
      let objectsWhenTransactionEnded = -1;
      inTransaction.mockImplementationOnce(
        async (work: (transaction: ErasureTransaction) => Promise<unknown>) => {
          const done = await work(tx);
          objectsWhenTransactionEnded = kit.driver.objects.size;
          return done;
        },
      );

      const result = await service.erase({ rut: RUT }, actor());

      expect(tx.purgeBiometrics).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'rut', organizationId: ORG_A }),
      );
      expect(objectsWhenTransactionEnded).toBe(2);
      expect(kit.driver.objects.size).toBe(0);
      expect(result.anonymized.biometricConsents).toBe(1);
      expect(result.deleted.biometricPoses).toBe(2);
      expect(result.imagesPendingDeletion).toBe(0);
      // Cada recorte borrado deja la fila sin clave y con `purgedAt`.
      expect(execute).toHaveBeenCalledWith(
        expect.stringContaining('"photoKey" = NULL, "purgedAt" = now()'),
        [
          ['e-1', 'e-2'],
          [faceKey(1), faceKey(2)],
        ],
      );
    });

    it('biometría: si R2 falla, la clave se conserva (la retención la reintenta) y se cuenta como pendiente', async () => {
      const key = `users/0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01/face/00000000-0000-4000-8000-000000000001.jpg`;
      kit.seed(key);
      kit.driver.failDeleteOf.add(key);
      tx.purgeBiometrics.mockResolvedValue({
        consentsRevoked: 1,
        posesPurged: 1,
        userIds: [],
        photos: [{ id: 'e-1', photoKey: key }],
      });

      const result = await service.erase({ rut: RUT }, actor());

      expect(result.imagesPendingDeletion).toBe(1);
      // No se vació ninguna fila de poses; solo se consultaron los recortes de
      // auditoría marcados (sin tocar `face_enrollments`).
      expect(
        (execute.mock.calls as Array<[string]>).filter(([sql]) =>
          sql.includes('"face_enrollments"'),
        ),
      ).toHaveLength(0);
    });

    it('la respuesta (que guarda la auditoría) no trae el RUT', async () => {
      matches.visits.erasable = [{ id: 'v1' }];

      const result = await service.erase({ rut: RUT }, actor());

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('12.345.678');
      expect(serialized).not.toContain('123456785');
      expect(result).not.toHaveProperty('id');
    });
  });

  describe('por patente', () => {
    const crop = (n: number) =>
      `org/${ORG_A}/plates/2026/10/01/00000000-0000-4000-8000-00000000000${n}-crop.jpg`;
    const frame = (n: number) =>
      `org/${ORG_A}/plates/2026/10/01/00000000-0000-4000-8000-00000000000${n}-frame.jpg`;

    it('detecciones: borra sus objetos en R2 y limpia las claves de las que no esperan al conserje', async () => {
      [crop(1), frame(1), crop(2), frame(2), frame(9)].forEach(kit.seed);
      matches.detections.erasable = [
        { id: 'd-1', plateCropKey: crop(1), fullFrameKey: frame(1) },
        { id: 'd-2', plateCropKey: crop(2), fullFrameKey: frame(2) },
        { id: 'd-none', plateCropKey: null, fullFrameKey: null },
      ];
      matches.detections.kept = [
        { id: 'd-pending', plateCropKey: null, fullFrameKey: frame(9) },
      ];

      const result = await service.erase({ plate: PLATE }, actor());

      // El objeto de la detección vigente (esperando al conserje) NO se toca.
      expect([...kit.driver.objects.keys()]).toEqual([frame(9)]);
      expect(tx.anonymizeDetections).toHaveBeenCalledWith(
        ['d-1', 'd-2', 'd-none'],
        expect.objectContaining({
          cropIds: ['d-1', 'd-2', 'd-none'],
          frameIds: ['d-1', 'd-2', 'd-none'],
        }),
      );
      expect(tx.deleteNotifications).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'plate', key: 'BBCD12' }),
        expect.objectContaining({
          detectionIds: ['d-1', 'd-2', 'd-none'],
        }),
        expect.objectContaining({ detectionIds: ['d-pending'] }),
        ERASURE_MAX_ROWS_PER_CATEGORY,
      );
      expect(result.anonymized.detections).toBe(3);
      expect(result.anonymized.accessAttempts).toBe(3);
      expect(result.skipped.detections).toBe(1);
      expect(result.imagesPendingDeletion).toBe(0);
      expect(JSON.stringify(result)).not.toContain('BBCD12');
      expect(JSON.stringify(result)).not.toContain('org/');
    });

    it('carrera con el traspaso: la clave apareció entre la lectura y el UPDATE condicionado -> se relee y se borra ese objeto (no queda huérfano)', async () => {
      kit.seed(crop(5));
      // Lectura 1: el recorte solo estaba en la columna legacy (sin clave).
      matches.detections.erasable = [
        { id: 'd-1', plateCropKey: null, fullFrameKey: null },
      ];
      tx.anonymizeDetections.mockImplementationOnce(() => {
        // El traspaso subió el objeto y fijó la clave: el UPDATE condicionado a
        // la clave leída (NULL) no afecta la fila.
        matches.detections.erasable = [
          { id: 'd-1', plateCropKey: crop(5), fullFrameKey: null },
        ];
        return Promise.resolve({ detections: 0, accessAttempts: 0 });
      });

      const result = await service.erase({ plate: PLATE }, actor());

      expect(tx.anonymizeDetections).toHaveBeenCalledTimes(2);
      const [first, second] = tx.anonymizeDetections.mock.calls;
      expect(first[1].read).toEqual([
        { id: 'd-1', plateCropKey: null, fullFrameKey: null },
      ]);
      expect(second[1].read).toEqual([
        { id: 'd-1', plateCropKey: crop(5), fullFrameKey: null },
      ]);
      // El objeto que apareció a mitad de camino se borró: sin huérfano.
      expect(kit.driver.objects.has(crop(5))).toBe(false);
      expect(result.anonymized.detections).toBe(1);
    });

    it('R2 falla en un objeto: se conserva SOLO esa clave y se informa en imagesPendingDeletion', async () => {
      [crop(1), frame(1), crop(2), frame(2)].forEach(kit.seed);
      kit.driver.failDeleteOf.add(frame(2));
      matches.detections.erasable = [
        { id: 'd-1', plateCropKey: crop(1), fullFrameKey: frame(1) },
        { id: 'd-2', plateCropKey: crop(2), fullFrameKey: frame(2) },
      ];

      const result = await service.erase({ plate: PLATE }, actor());

      expect(tx.anonymizeDetections).toHaveBeenCalledWith(
        ['d-1', 'd-2'],
        expect.objectContaining({ cropIds: ['d-1', 'd-2'], frameIds: ['d-1'] }),
      );
      expect(kit.driver.objects.has(frame(2))).toBe(true);
      expect(result.imagesPendingDeletion).toBe(1);
      expect(result.anonymized.detections).toBe(2);
    });

    it('vehículos de visita: borra los huérfanos DESPUÉS de soltar las visitas; los que usa una visita vigente se omiten', async () => {
      matches.visits.erasable = [{ id: 'v-done' }];
      matches.vehicles.erasable = [{ id: 'veh-orphan' }];
      matches.vehicles.kept = [{ id: 'veh-in-use' }];

      const result = await service.erase({ plate: PLATE }, actor());

      expect(tx.deleteVisitorVehicles).toHaveBeenCalledWith(['veh-orphan']);
      expect(tx.anonymizeVisits.mock.invocationCallOrder[0]).toBeLessThan(
        tx.findVisitorVehicles.mock.invocationCallOrder[0],
      );
      expect(result.deleted.visitorVehicles).toBe(1);
      expect(result.skipped.visitorVehicles).toBe(1);
    });
  });

  describe('lotes acotados por request (cyber B7)', () => {
    it('si una categoría tiene más de 500 filas procesa 500 y responde complete: false', async () => {
      matches.visits.erasable = ids('v', ERASURE_MAX_ROWS_PER_CATEGORY + 20);

      const result = await service.erase({ rut: RUT }, actor());

      expect(tx.anonymizeVisits.mock.calls[0][0]).toHaveLength(
        ERASURE_MAX_ROWS_PER_CATEGORY,
      );
      expect(result.anonymized.visits).toBe(ERASURE_MAX_ROWS_PER_CATEGORY);
      expect(result.complete).toBe(false);
    });

    it('exactamente 500: completo', async () => {
      matches.visits.erasable = ids('v', ERASURE_MAX_ROWS_PER_CATEGORY);

      await expect(service.erase({ rut: RUT }, actor())).resolves.toMatchObject(
        { complete: true },
      );
    });

    it('notificaciones en el tope: complete: false (repetir el pedido)', async () => {
      tx.deleteNotifications.mockResolvedValue(ERASURE_MAX_ROWS_PER_CATEGORY);

      await expect(service.erase({ rut: RUT }, actor())).resolves.toMatchObject(
        { complete: false },
      );
    });
  });

  describe('acotado al condominio', () => {
    it('el Administrador solo suprime en SU condominio', async () => {
      await service.erase({ plate: PLATE }, actor());

      expect(tx.findVisits).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: ORG_A }),
        'erasable',
        expect.any(Number),
      );
    });

    it('si pide otro condominio: 403 sin abrir la transacción', async () => {
      await expect(
        service.erase({ plate: PLATE, organizationId: ORG_B }, actor()),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(inTransaction).not.toHaveBeenCalled();
    });

    it('el super-admin suprime en el condominio que indica', async () => {
      const result = await service.erase(
        { rut: RUT, organizationId: ORG_B },
        actor({ isSuperAdmin: true, organizationId: null }),
      );

      expect(tx.findVisits).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: ORG_B }),
        'erasable',
        expect.any(Number),
      );
      expect(result.organizationId).toBe(ORG_B);
    });
  });

  describe('por usuario', () => {
    it('valida que el actor pueda administrarlo y lo anonimiza sin esperar el plazo, sin llamar a Cloudinary', async () => {
      anonymize.mockResolvedValueOnce({
        alreadyAnonymized: false,
        picturesDeleted: 0,
        picturePending: true,
      });

      const result = await service.erase({ userId: USER_ID }, actor());

      expect(assertCanAnonymizeForActor).toHaveBeenCalledWith(
        USER_ID,
        expect.objectContaining({ userId: 'admin-1' }),
      );
      expect(anonymize).toHaveBeenCalledWith(USER_ID);
      expect(
        assertCanAnonymizeForActor.mock.invocationCallOrder[0],
      ).toBeLessThan(anonymize.mock.invocationCallOrder[0]);
      expect(result).toMatchObject({
        criterion: 'userId',
        id: USER_ID,
        organizationId: ORG_A,
        anonymized: { users: 1 },
        imagesPendingDeletion: 1,
        complete: true,
      });
      expect(inTransaction).not.toHaveBeenCalled();
    });

    it('fuera del alcance, sin jerarquía o cuenta de personal: no anonimiza', async () => {
      assertCanAnonymizeForActor.mockRejectedValueOnce(
        new ForbiddenException('cuenta de personal'),
      );

      await expect(
        service.erase({ userId: USER_ID }, actor()),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(anonymize).not.toHaveBeenCalled();
    });

    it('si no está deshabilitado: 409 (lo decide UsersService)', async () => {
      anonymize.mockRejectedValueOnce(new ConflictException('deshabilitada'));

      await expect(
        service.erase({ userId: USER_ID }, actor()),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('ya anonimizado: idempotente (users: 0)', async () => {
      anonymize.mockResolvedValueOnce({
        alreadyAnonymized: true,
        picturesDeleted: 0,
        picturePending: false,
      });

      const result = await service.erase({ userId: USER_ID }, actor());

      expect(result.anonymized.users).toBe(0);
    });
  });
});
